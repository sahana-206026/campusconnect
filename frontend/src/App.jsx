import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

const configuredApiBase = (import.meta.env.VITE_API_BASE_URL || "").trim();
const API_BASE = (configuredApiBase || (import.meta.env.DEV ? "http://127.0.0.1:8001" : "")).replace(/\/+$/, "");
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isClosed = (status) => ["closed", "archived", "cancelled", "canceled"].includes(String(status || "").toLowerCase());
const isArchived = (status) => String(status || "").toLowerCase() === "archived";

async function api(path, options = {}) {
  if (!API_BASE) {
    throw new Error("VITE_API_BASE_URL is not configured for this deployment.");
  }
  let baseUrl;
  try {
    baseUrl = new URL(API_BASE);
  } catch {
    throw new Error("VITE_API_BASE_URL must be an absolute HTTP or HTTPS URL.");
  }
  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new Error("VITE_API_BASE_URL must use HTTP or HTTPS.");
  }
  if (import.meta.env.PROD && baseUrl.protocol !== "https:") {
    throw new Error("The deployed API URL must use HTTPS.");
  }

  let response;
  try {
    response = await fetch(`${baseUrl.toString().replace(/\/+$/, "")}${path}`, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    });
  } catch (requestError) {
    if (requestError instanceof TypeError) {
      throw new Error(
        `Could not reach the Flask API at ${baseUrl.origin}. Check that VITE_API_BASE_URL points to your Render API service, not the frontend website, and that API CORS is enabled.`,
      );
    }
    throw requestError;
  }
  const body = await response.text();
  let payload = null;
  if (body) {
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error(`API returned invalid JSON (${response.status})`);
    }
  }
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status})`);
  }
  return payload;
}

function readSetting(key, fallback = "") {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeSetting(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The app remains usable when browser storage is disabled.
  }
}

function App() {
  const [role, setRole] = useState(() => readSetting("cc-role", "student"));
  const [studentId, setStudentId] = useState(() => readSetting("cc-student-id"));
  const [organizerId, setOrganizerId] = useState(() => readSetting("cc-organizer-id"));
  const [page, setPage] = useState(() => {
    const savedRole = readSetting("cc-role", "student");
    const defaultPage = savedRole === "student" ? "discover" : "overview";
    const savedPage = readSetting("cc-page", defaultPage);
    return savedRole === "student"
      ? (["discover", "my-events", "saved"].includes(savedPage) ? savedPage : "discover")
      : (["overview", "manage"].includes(savedPage) ? savedPage : "overview");
  });
  const [events, setEvents] = useState([]);
  const [registrations, setRegistrations] = useState({});
  const [favorites, setFavorites] = useState(() => {
    try {
      return JSON.parse(readSetting("cc-favorites", "[]")).filter((id) => typeof id === "string");
    } catch {
      return [];
    }
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [eventFilter, setEventFilter] = useState("all");
  const [eventSort, setEventSort] = useState("popular");
  const [eventLayout, setEventLayout] = useState("grid");
  const [detailsEvent, setDetailsEvent] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const [busy, setBusy] = useState("");
  const [rosterRows, setRosterRows] = useState([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterError, setRosterError] = useState("");
  const [rosterQuery, setRosterQuery] = useState("");
  const loadSequence = useRef(0);
  const rosterSequence = useRef(0);

  const loadData = useCallback(async (quiet = false) => {
    const sequence = ++loadSequence.current;
    if (!quiet) setRefreshing(true);
    try {
      const eventRows = await api("/api/events");
      const registrationPairs = await Promise.all(
        eventRows.map(async (event) => [
          event.id,
          await api(`/api/events/${encodeURIComponent(event.id)}/registrations`),
        ]),
      );
      if (sequence === loadSequence.current) {
        setEvents(eventRows);
        setRegistrations(Object.fromEntries(registrationPairs));
        setError("");
      }
    } catch (loadError) {
      if (sequence === loadSequence.current) {
        setError(loadError.message || "Unable to load events. Check the API connection and try again.");
      }
    } finally {
      if (sequence === loadSequence.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    loadData();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") loadData(true);
    }, 12000);
    const refreshOnFocus = () => {
      if (document.visibilityState === "visible") loadData(true);
    };
    document.addEventListener("visibilitychange", refreshOnFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [loadData]);

  useEffect(() => writeSetting("cc-role", role), [role]);
  useEffect(() => writeSetting("cc-student-id", studentId), [studentId]);
  useEffect(() => writeSetting("cc-organizer-id", organizerId), [organizerId]);
  useEffect(() => writeSetting("cc-page", page), [page]);
  useEffect(() => writeSetting("cc-favorites", JSON.stringify(favorites)), [favorites]);
  useEffect(() => {
    if (!drawer && !detailsEvent) return undefined;
    function closeOnEscape(event) {
      if (event.key === "Escape") {
        setDrawer(null);
        setDetailsEvent(null);
      }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [detailsEvent, drawer]);

  const totalRegistrations = useMemo(
    () => Object.values(registrations).reduce((sum, rows) => sum + rows.length, 0),
    [registrations],
  );
  const activeEvents = events.filter((event) => !isArchived(event.status));
  const ownedEvents = organizerId && UUID_PATTERN.test(organizerId)
    ? activeEvents.filter((event) => event.organizer_id.toLowerCase() === organizerId.toLowerCase())
    : [];
  const myRegisteredIds = useMemo(() => new Set(
    Object.entries(registrations)
      .filter(([, rows]) => rows.some((row) => row.user_id.toLowerCase() === studentId.toLowerCase()))
      .map(([eventId]) => eventId),
  ), [registrations, studentId]);
  const studentEvents = useMemo(() => {
    let rows = activeEvents.filter((event) => {
      const matchesQuery = `${event.title} ${event.organizer_id}`.toLowerCase().includes(query.toLowerCase());
      const matchesPage = page === "my-events"
        ? myRegisteredIds.has(event.id)
        : page === "saved"
          ? favorites.includes(event.id)
          : true;
      const matchesFilter = eventFilter === "all"
        || (eventFilter === "open" && !isClosed(event.status) && Number(event.capacity) > (registrations[event.id] || []).length)
        || (eventFilter === "registered" && myRegisteredIds.has(event.id));
      return matchesQuery && matchesPage && matchesFilter;
    });
    rows = [...rows];
    if (eventSort === "popular") {
      rows.sort((a, b) => (registrations[b.id] || []).length - (registrations[a.id] || []).length);
    } else if (eventSort === "available") {
      rows.sort((a, b) => (Number(b.capacity) - (registrations[b.id] || []).length) - (Number(a.capacity) - (registrations[a.id] || []).length));
    } else {
      rows.sort((a, b) => a.title.localeCompare(b.title));
    }
    return rows;
  }, [activeEvents, eventFilter, eventSort, favorites, myRegisteredIds, page, query, registrations]);
  const featuredEvent = activeEvents.find((event) => !isClosed(event.status) && Number(event.capacity) > (registrations[event.id] || []).length);
  const organizerFillRate = ownedEvents.length
    ? Math.round(ownedEvents.reduce((sum, event) => sum + Math.min((registrations[event.id] || []).length, Number(event.capacity) || 0) / (Number(event.capacity) || 1), 0) / ownedEvents.length * 100)
    : 0;
  const latestRegistrations = ownedEvents
    .flatMap((event) => (registrations[event.id] || []).map((row) => ({ ...row, eventTitle: event.title })))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
    .slice(0, 5);
  const currentDetailsEvent = detailsEvent
    ? activeEvents.find((event) => event.id === detailsEvent.id) || detailsEvent
    : null;

  function changeRole(nextRole) {
    setRole(nextRole);
    setPage(nextRole === "student" ? "discover" : "overview");
    setNotice("");
    setError("");
  }

  function navigate(nextPage) {
    setPage(nextPage);
    setQuery("");
    setEventFilter("all");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function toggleFavorite(eventId) {
    setFavorites((current) => current.includes(eventId)
      ? current.filter((id) => id !== eventId)
      : [...current, eventId]);
  }

  async function perform(key, callback, successMessage) {
    setBusy(key);
    setError("");
    setNotice("");
    try {
      await callback();
      await loadData(true);
      if (successMessage) setNotice(successMessage);
      return true;
    } catch (actionError) {
      setError(actionError.message || "The action could not be completed.");
      return false;
    } finally {
      setBusy("");
    }
  }

  function saveEvent(event) {
    return perform(
      event.id ? `event-${event.id}` : "event-create",
      async () => {
        if (!UUID_PATTERN.test(organizerId)) throw new Error("Enter a valid organizer UUID first.");
        const body = { title: event.title, capacity: Number(event.capacity) };
        if (event.id) {
          await api(`/api/events/${encodeURIComponent(event.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ ...body, status: event.status }),
          });
        } else {
          await api("/api/events", {
            method: "POST",
            body: JSON.stringify({ ...body, organizer_id: organizerId }),
          });
        }
      },
      event.id ? "Event updated." : "Event created.",
    ).then((succeeded) => {
      if (succeeded) setDrawer(null);
    });
  }

  function changeEventStatus(event, status) {
    return perform(`event-${event.id}`, () => api(`/api/events/${encodeURIComponent(event.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ title: event.title, capacity: Number(event.capacity), status }),
    }), status === "archived" ? "Event archived." : `Event ${status}.`);
  }

  function toggleRegistration(event) {
    if (!UUID_PATTERN.test(studentId)) {
      setError("Enter a valid student UUID before registering or deregistering.");
      return;
    }
    const alreadyRegistered = myRegisteredIds.has(event.id);
    perform(`registration-${event.id}`, () => api("/api/registrations", {
      method: alreadyRegistered ? "DELETE" : "POST",
      body: JSON.stringify({ user_id: studentId, event_id: event.id }),
    }), alreadyRegistered ? "Registration removed; the seat is available again." : "You are registered.");
  }

  async function openRoster(event) {
    const sequence = ++rosterSequence.current;
    setDrawer({ mode: "roster", event });
    setRosterLoading(true);
    setRosterError("");
    setRosterQuery("");
    try {
      const rows = await api(`/api/events/${encodeURIComponent(event.id)}/registrations`);
      if (sequence === rosterSequence.current) setRosterRows(rows);
    } catch (loadError) {
      if (sequence === rosterSequence.current) {
        setRosterError(loadError.message || "Unable to load registered students.");
      }
    } finally {
      if (sequence === rosterSequence.current) setRosterLoading(false);
    }
  }

  const filteredRoster = rosterRows.filter((row) => row.user_id.toLowerCase().includes(rosterQuery.toLowerCase()));

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="CampusConnect home" onClick={(event) => { event.preventDefault(); navigate(role === "student" ? "discover" : "overview"); }}>
          <span className="brand-mark">C</span>
          <span>Campus<span className="brand-light">Connect</span></span>
        </a>
        <div className="topbar-right">
          <span className="live-indicator"><i /> Live directory <span className="live-divider" /> Syncing every 12 sec</span>
          <div className="role-switch" aria-label="Switch user role">
            <button className={role === "student" ? "selected" : ""} onClick={() => changeRole("student")}>Student</button>
            <button className={role === "organizer" ? "selected" : ""} onClick={() => changeRole("organizer")}>Organizer</button>
          </div>
          <button className="button button-quiet top-refresh" onClick={() => loadData()} disabled={refreshing} aria-label="Refresh events">
            <span className={refreshing ? "refresh-icon spinning" : "refresh-icon"}>↻</span>
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-label">{role === "student" ? "STUDENT SPACE" : "ORGANIZER SPACE"}</div>
          {role === "student" ? (
            <nav className="side-nav" aria-label="Student pages">
              <button className={page === "discover" ? "current" : ""} onClick={() => navigate("discover")}><span className="nav-icon">⌕</span><span>Discover events</span><span className="nav-count">{activeEvents.length}</span></button>
              <button className={page === "my-events" ? "current" : ""} onClick={() => navigate("my-events")}><span className="nav-icon">▣</span><span>My registrations</span><span className="nav-count">{myRegisteredIds.size}</span></button>
              <button className={page === "saved" ? "current" : ""} onClick={() => navigate("saved")}><span className="nav-icon">♡</span><span>Saved events</span><span className="nav-count">{favorites.length}</span></button>
            </nav>
          ) : (
            <nav className="side-nav" aria-label="Organizer pages">
              <button className={page === "overview" ? "current" : ""} onClick={() => navigate("overview")}><span className="nav-icon">◫</span><span>Overview</span></button>
              <button className={page === "manage" ? "current" : ""} onClick={() => navigate("manage")}><span className="nav-icon">▤</span><span>Manage events</span><span className="nav-count">{ownedEvents.length}</span></button>
            </nav>
          )}
          <div className="sidebar-spacer" />
          <label className="profile-card">
            <span className="profile-avatar">{role === "student" ? "S" : "O"}</span>
            <span className="profile-copy"><strong>{role === "student" ? "Student profile" : "Organizer profile"}</strong><small>{role === "student" ? "UUID, no sign-in" : "UUID, no sign-in"}</small></span>
            <input
              aria-label={role === "student" ? "Your student UUID" : "Organizer UUID"}
              value={role === "student" ? studentId : organizerId}
              onChange={(event) => role === "student" ? setStudentId(event.target.value.trim()) : setOrganizerId(event.target.value.trim())}
              placeholder="Add UUID"
              className="profile-id-input"
            />
          </label>
          <div className="sidebar-footnote"><span className="privacy-icon">◇</span>Saved events stay on this device.</div>
        </aside>

        <main className="page-wrap">
          <section className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line" /> {role === "student" ? "YOUR CAMPUS, YOUR CALENDAR" : "PLAN · PUBLISH · CONNECT"}</div>
              <h1>{role === "student"
                ? ({ discover: "Find your next thing.", "my-events": "Your campus plans.", saved: "Your shortlist." }[page] || "Find your next thing.")
                : (page === "manage" ? "Your event studio." : "Make campus happen.")}</h1>
              <p>{role === "student"
                ? ({ discover: "Good things happen when you show up. See what’s on around campus.", "my-events": "Every event you’ve claimed a seat for, all in one place.", saved: "The events you’ve bookmarked for later." }[page] || "")
                : (page === "manage" ? "One place to shape events, capacity, and participation." : "A clear view of your events and the students joining in.")}</p>
            </div>
            <div className="heading-actions">
              {role === "organizer" && page === "manage" && <button className="button button-primary" onClick={() => setDrawer({ mode: "edit", event: null })}><span>＋</span> Create event</button>}
              <span className="updated-label"><span className="pulse-dot" /> Live data</span>
            </div>
          </section>
          <label className="mobile-identity">
            <span>{role === "student" ? "Student UUID" : "Organizer UUID"}</span>
            <input
              aria-label={role === "student" ? "Your student UUID" : "Organizer UUID"}
              value={role === "student" ? studentId : organizerId}
              onChange={(event) => role === "student" ? setStudentId(event.target.value.trim()) : setOrganizerId(event.target.value.trim())}
              placeholder="Paste your UUID"
            />
          </label>

          {error && <div className="message message-error" role="alert"><span>!</span>{error}<button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
          {notice && <div className="message message-success" role="status"><span>✓</span>{notice}<button onClick={() => setNotice("")} aria-label="Dismiss notice">×</button></div>}

          {role === "student" && page === "discover" && (
            <>
              {featuredEvent && !loading && (
                <section className="welcome-banner">
                  <div className="welcome-orbit orbit-one" /><div className="welcome-orbit orbit-two" />
                  <div className="welcome-content">
                    <span className="welcome-kicker"><span /> SOMETHING’S HAPPENING</span>
                    <h2>Make room for<br /><em>something new.</em></h2>
                    <p>There are {activeEvents.filter((event) => !isClosed(event.status) && Number(event.capacity) > (registrations[event.id] || []).length).length} events open for registration right now.</p>
                    <button className="welcome-button" onClick={() => setDetailsEvent(featuredEvent)}>Take a look <span>↗</span></button>
                  </div>
                  <div className="featured-ticket" role="button" tabIndex={0} onClick={() => setDetailsEvent(featuredEvent)} onKeyDown={(event) => event.key === "Enter" && setDetailsEvent(featuredEvent)}>
                    <div className="ticket-top"><span>ON CAMPUS</span><span className="ticket-stamp">CC / LIVE</span></div>
                    <div className="ticket-art"><span>{eventMonogram(featuredEvent.title)}</span><i /><i /><i /></div>
                    <div className="ticket-bottom"><div><small>UP NEXT TO DISCOVER</small><strong>{featuredEvent.title}</strong></div><span className="ticket-arrow">↗</span></div>
                  </div>
                  <div className="banner-scribble">show up<br />for yourself ↗</div>
                </section>
              )}
              <div className="student-summary-strip">
                <div><span className="summary-icon">✳</span><span><strong>{activeEvents.length} campus events</strong><small>Listed in the directory</small></span></div>
                <div><span className="summary-icon">▣</span><span><strong>{myRegisteredIds.size} registrations</strong><small>Seats saved for you</small></span></div>
                <button onClick={() => navigate("my-events")}>See my plans <span>→</span></button>
              </div>
              <section className="content-section">
                <div className="section-heading">
                  <div><span className="section-kicker">THE CAMPUS BOARD</span><h2>Something for your day</h2><p>Browse events, check the room, and save your seat.</p></div>
                  <button className="link-button" onClick={() => { setEventFilter("all"); navigate("discover"); document.getElementById("event-browser")?.scrollIntoView({ behavior: "smooth" }); }}>Explore all events <span>↗</span></button>
                </div>
                {loading ? <LoadingState /> : activeEvents.length === 0 ? <EmptyState title="The board is quiet for now" body="New campus events will show up here when an organizer publishes them." /> : (
                  <div className="event-grid home-event-grid">
                    {activeEvents.slice(0, 3).map((event) => <EventCard key={event.id} event={event} registered={myRegisteredIds.has(event.id)} favorite={favorites.includes(event.id)} count={(registrations[event.id] || []).length} busy={busy === `registration-${event.id}`} onToggle={() => toggleRegistration(event)} onFavorite={() => toggleFavorite(event.id)} onDetails={() => setDetailsEvent(event)} />)}
                  </div>
                )}
              </section>
              <section className="content-section event-browser" id="event-browser">
                <EventBrowserControls query={query} onQuery={setQuery} filter={eventFilter} onFilter={setEventFilter} sort={eventSort} onSort={setEventSort} layout={eventLayout} onLayout={setEventLayout} count={studentEvents.length} />
                {loading ? <LoadingState /> : studentEvents.length === 0 ? <EmptyState title={page === "saved" ? "Nothing saved yet" : "No events match that search"} body={page === "saved" ? "Tap the bookmark on an event card and it’ll be waiting here." : "Try another title or clear your filters."} /> : (
                  <div className={eventLayout === "grid" ? "event-grid" : "event-list"}>
                    {studentEvents.map((event) => <EventCard key={event.id} event={event} registered={myRegisteredIds.has(event.id)} favorite={favorites.includes(event.id)} count={(registrations[event.id] || []).length} busy={busy === `registration-${event.id}`} onToggle={() => toggleRegistration(event)} onFavorite={() => toggleFavorite(event.id)} onDetails={() => setDetailsEvent(event)} />)}
                  </div>
                )}
              </section>
            </>
          )}

          {role === "student" && (page === "my-events" || page === "saved") && (
            <section className="content-section personal-events-section">
              <EventBrowserControls query={query} onQuery={setQuery} filter={eventFilter} onFilter={setEventFilter} sort={eventSort} onSort={setEventSort} layout={eventLayout} onLayout={setEventLayout} count={studentEvents.length} compact />
              {loading ? <LoadingState /> : studentEvents.length === 0 ? (
                <EmptyState title={page === "saved" ? "Your saved list is empty" : myRegisteredIds.size === 0 ? "No registrations yet" : "No events match that search"} body={page === "saved" ? "Save events from Discover to keep a shortlist." : "Browse the campus board and register for an event to see it here."} actionLabel={page === "saved" || myRegisteredIds.size === 0 ? "Discover events" : undefined} onAction={() => navigate("discover")} />
              ) : <div className={eventLayout === "grid" ? "event-grid" : "event-list"}>{studentEvents.map((event) => <EventCard key={event.id} event={event} registered={myRegisteredIds.has(event.id)} favorite={favorites.includes(event.id)} count={(registrations[event.id] || []).length} busy={busy === `registration-${event.id}`} onToggle={() => toggleRegistration(event)} onFavorite={() => toggleFavorite(event.id)} onDetails={() => setDetailsEvent(event)} />)}</div>}
            </section>
          )}

          {role === "organizer" && page === "overview" && (
            <>
              <section className="organizer-welcome">
                <div className="organizer-welcome-copy">
                  <span className="welcome-kicker">ORGANIZER DASHBOARD</span>
                  <h2>Your ideas bring<br />people <em>together.</em></h2>
                  <p>See how your campus events are doing and what needs your attention.</p>
                  <button className="welcome-button" onClick={() => navigate("manage")}>Go to event studio <span>→</span></button>
                </div>
                <div className="organizer-art" aria-hidden="true"><div className="art-ring ring-a" /><div className="art-ring ring-b" /><div className="art-card"><span>CC</span><strong>{ownedEvents.length.toString().padStart(2, "0")}</strong><small>YOUR EVENTS</small></div><span className="art-star">✳</span><span className="art-caption">make<br />it real</span></div>
              </section>
              <section className="organizer-metrics">
                <Metric label="Published events" value={ownedEvents.length} note="Your active listings" />
                <Metric label="Student registrations" value={ownedEvents.reduce((sum, event) => sum + (registrations[event.id] || []).length, 0)} note="Across your events" />
                <Metric label="Average fill rate" value={`${organizerFillRate}%`} note="Seats claimed on average" />
              </section>
              <div className="dashboard-columns">
                <section className="dashboard-panel">
                  <div className="panel-heading"><div><span className="section-kicker">KEEP AN EYE ON</span><h2>Your events</h2></div><button className="link-button" onClick={() => navigate("manage")}>Manage all <span>↗</span></button></div>
                  {!UUID_PATTERN.test(organizerId) ? <IdentityPrompt role="organizer" /> : loading ? <LoadingState /> : ownedEvents.length === 0 ? <EmptyState title="Your first event starts here" body="Create a listing and invite the campus in." actionLabel="Create an event" onAction={() => setDrawer({ mode: "edit", event: null })} /> : (
                    <div className="mini-event-list">{ownedEvents.slice(0, 4).map((event) => <OrganizerEventRow key={event.id} event={event} count={(registrations[event.id] || []).length} onRoster={() => openRoster(event)} onEdit={() => { navigate("manage"); setDrawer({ mode: "edit", event }); }} />)}</div>
                  )}
                </section>
                <section className="dashboard-panel activity-panel">
                  <div className="panel-heading"><div><span className="section-kicker">RECENT ACTIVITY</span><h2>New faces</h2></div><span className="activity-count">{latestRegistrations.length} recent</span></div>
                  {!UUID_PATTERN.test(organizerId) ? <IdentityPrompt role="organizer" /> : loading ? <LoadingState /> : latestRegistrations.length === 0 ? <EmptyState title="Your roster will grow here" body="When students register, recent activity appears here." /> : (
                    <div className="activity-list">{latestRegistrations.map((item) => <div className="activity-row" key={item.id}><span className="activity-avatar">{item.user_id.slice(0, 1).toUpperCase()}</span><div><strong>{shortId(item.user_id)}</strong><small>joined {item.eventTitle}</small></div><time>{formatRelative(item.created_at)}</time></div>)}</div>
                  )}
                </section>
              </div>
            </>
          )}

          {role === "organizer" && page === "manage" && (
            <section className="content-section manage-section">
              <div className="manage-intro"><div><span className="section-kicker">YOUR EVENT STUDIO</span><h2>Shape the campus calendar.</h2><p>Update your listings and see registration at a glance.</p></div><span className="manage-count">{ownedEvents.length.toString().padStart(2, "0")} <small>EVENTS</small></span></div>
              {!UUID_PATTERN.test(organizerId) ? <IdentityPrompt role="organizer" /> : loading ? <LoadingState /> : ownedEvents.length === 0 ? <EmptyState title="No events on your board yet" body="Create your first event to get the campus talking." actionLabel="Create an event" onAction={() => setDrawer({ mode: "edit", event: null })} /> : (
                <div className="manage-event-list">{ownedEvents.map((event, index) => {
                  const count = (registrations[event.id] || []).length;
                  const remaining = Math.max(0, Number(event.capacity) - count);
                  return (
                    <article className="manage-event-card" key={event.id}>
                      <div className={`manage-index index-${index % 4}`}><span>{String(index + 1).padStart(2, "0")}</span><b>{eventMonogram(event.title)}</b></div>
                      <div className="manage-main"><div className="manage-title-row"><h3>{event.title}</h3><StatusBadge status={event.status} /></div><div className="manage-owner">Created by you <span>·</span> {shortId(event.organizer_id)}</div><div className="manage-progress"><div className="progress-track"><span style={{ width: `${Number(event.capacity) ? Math.min(100, count / Number(event.capacity) * 100) : 0}%` }} /></div><small>{count} registered <span>·</span> {remaining} seats available</small></div></div>
                      <div className="manage-actions"><button className="button button-quiet" onClick={() => openRoster(event)}>Participants <span>↗</span></button><button className="icon-action" aria-label={`Edit ${event.title}`} onClick={() => setDrawer({ mode: "edit", event })}>✎</button><button className="icon-action" aria-label={isClosed(event.status) ? `Reopen ${event.title}` : `Close ${event.title}`} disabled={busy === `event-${event.id}`} onClick={() => changeEventStatus(event, isClosed(event.status) ? "open" : "closed")}>{isClosed(event.status) ? "↻" : "Ⅱ"}</button><button className="icon-action danger-action" aria-label={`Archive ${event.title}`} onClick={() => { if (window.confirm(`Archive “${event.title}”? Existing registrations will be kept.`)) changeEventStatus(event, "archived"); }}>⌫</button></div>
                    </article>
                  );
                })}</div>
              )}
            </section>
          )}

          <footer className="page-footer"><span><b>CampusConnect</b> · Show up for campus.</span><span>Fresh data, automatically</span></footer>
        </main>
      </div>

      {currentDetailsEvent && (
        <div className="details-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailsEvent(null); }}>
          <section className="details-dialog" role="dialog" aria-modal="true" aria-labelledby="details-title">
            <button className="details-close" onClick={() => setDetailsEvent(null)} aria-label="Close event details">×</button>
            <div className="details-art"><span className="details-art-label">CAMPUSCONNECT · EVENT SPOTLIGHT</span><span className="details-monogram">{eventMonogram(currentDetailsEvent.title)}</span><i /><i /><i /></div>
            <div className="details-content"><div className="details-kicker"><span className={isClosed(currentDetailsEvent.status) ? "dot-muted" : ""} />{isClosed(currentDetailsEvent.status) ? "REGISTRATION CLOSED" : "YOU’RE INVITED"}</div><h2 id="details-title">{currentDetailsEvent.title}</h2><div className="details-organizer"><span className="organizer-glyph">◎</span><span><small>HOSTED BY</small><strong>{currentDetailsEvent.organizer_id}</strong></span></div><div className="details-capacity"><div><span>Seats claimed</span><strong>{(registrations[currentDetailsEvent.id] || []).length}<small> / {currentDetailsEvent.capacity}</small></strong></div><div className="details-meter"><span style={{ width: `${Number(currentDetailsEvent.capacity) ? Math.min(100, (registrations[currentDetailsEvent.id] || []).length / Number(currentDetailsEvent.capacity) * 100) : 0}%` }} /></div><small>{Math.max(0, Number(currentDetailsEvent.capacity) - (registrations[currentDetailsEvent.id] || []).length)} seats left</small></div><div className="details-actions"><button className={`button ${myRegisteredIds.has(currentDetailsEvent.id) ? "button-registered" : "button-primary"}`} disabled={Boolean(busy) || (!myRegisteredIds.has(currentDetailsEvent.id) && (isClosed(currentDetailsEvent.status) || (registrations[currentDetailsEvent.id] || []).length >= Number(currentDetailsEvent.capacity)))} onClick={() => toggleRegistration(currentDetailsEvent)}>{busy ? "Saving…" : myRegisteredIds.has(currentDetailsEvent.id) ? "Deregister" : "Register for event"}</button><button className="button button-quiet" onClick={() => toggleFavorite(currentDetailsEvent.id)}>{favorites.includes(currentDetailsEvent.id) ? "♥ Saved" : "♡ Save for later"}</button></div><p className="details-note">Event information shown here is synced from the campus directory.</p></div>
          </section>
        </div>
      )}

      {drawer && (
        <div className="drawer-scrim" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setDrawer(null);
        }}>
          <aside className="drawer" role="dialog" aria-modal="true" aria-label={drawer.mode === "roster" ? "Event roster" : drawer.event ? "Edit event" : "Create event"}>
            <div className="drawer-header">
              <div><span className="eyebrow">{drawer.mode === "roster" ? "PARTICIPATION LIST" : "ORGANIZER ACTION"}</span><h2>{drawer.mode === "roster" ? drawer.event.title : drawer.event ? "Edit event" : "Create new event"}</h2></div>
              <button className="close-button" onClick={() => setDrawer(null)} aria-label="Close panel">×</button>
            </div>
            {drawer.mode === "roster" ? (
              <div className="drawer-body">
                <div className="roster-summary"><span>Registered students</span><strong>{rosterRows.length} <small>/ {drawer.event.capacity}</small></strong></div>
                <label className="search-field roster-search"><span aria-hidden="true">⌕</span><input value={rosterQuery} onChange={(event) => setRosterQuery(event.target.value)} placeholder="Filter by student UUID" aria-label="Filter roster" /></label>
                {rosterLoading ? <LoadingState /> : rosterError ? <div className="message message-error" role="alert">{rosterError}</div> : filteredRoster.length === 0 ? <EmptyState title="No students found" body={rosterRows.length ? "No UUIDs match your filter." : "Registrations will appear here as students claim seats."} /> : (
                  <div className="roster-list">
                    {filteredRoster.map((row) => <div className="roster-row" key={row.id}><span className="avatar">{row.user_id.slice(0, 1).toUpperCase()}</span><div><strong>{row.user_id}</strong><small>Student UUID</small></div><time>{row.created_at ? new Date(row.created_at).toLocaleDateString() : "—"}</time></div>)}
                  </div>
                )}
              </div>
            ) : (
              <EventEditor
                key={drawer.event?.id || "create"}
                event={drawer.event}
                busy={Boolean(busy)}
                onCancel={() => setDrawer(null)}
                onSave={saveEvent}
              />
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value, note }) {
  return <article className="metric-card"><div className="metric-label">{label}<span>↗</span></div><strong>{value}</strong><small>{note}</small></article>;
}

function EventCard({ event, registered, favorite, count, busy, onToggle, onFavorite, onDetails }) {
  const capacity = Number(event.capacity) || 0;
  const remaining = Math.max(0, capacity - count);
  const closed = isClosed(event.status);
  const progress = capacity ? Math.min(100, (count / capacity) * 100) : 0;
  return (
    <article className="event-card">
      <div className={`event-cover cover-${hashTitle(event.title) % 4}`}>
        <span className="cover-tag"><i className={closed ? "dot-muted" : ""} />{closed ? "CLOSED" : "CAMPUS EVENT"}</span>
        <span className="cover-monogram">{eventMonogram(event.title)}</span>
        <span className="cover-orbit orbit-a" /><span className="cover-orbit orbit-b" />
        <button className={`favorite-button ${favorite ? "is-favorite" : ""}`} onClick={(clickEvent) => { clickEvent.stopPropagation(); onFavorite(); }} aria-label={favorite ? "Remove saved event" : "Save event"}>{favorite ? "♥" : "♡"}</button>
        <button className="cover-cta" onClick={onDetails}>VIEW EVENT ↗</button>
      </div>
      <div className="event-card-body">
        <div className="card-kicker"><span className={closed ? "status-dot dot-muted" : "status-dot"} />{closed ? "Registration closed" : remaining === 0 ? "Fully booked" : "Registration open"}<span className="card-capacity">{count} / {capacity}</span></div>
        <h3><button className="event-title-button" onClick={onDetails}>{event.title}</button></h3>
        <div className="event-meta"><span className="meta-icon">◎</span><span>Organizer</span><code title={event.organizer_id}>{shortId(event.organizer_id)}</code></div>
        <div className="capacity-block"><div className="capacity-label"><span>{remaining === 0 ? "No seats remaining" : `${remaining} seats remaining`}</span><span>{Math.round(progress)}%</span></div><div className="capacity-track"><span style={{ width: `${progress}%` }} /></div></div>
        <div className="card-bottom"><span className={remaining <= 5 && remaining > 0 ? "capacity-alert" : "card-footnote"}>{registered ? "Your seat is saved" : closed ? "This event is closed" : remaining === 0 ? "Event is full" : remaining <= 5 ? "Filling fast" : `${count} people going`}</span>
          <div className="card-actions"><button className="details-link" onClick={onDetails}>Details</button><button className={`button ${registered ? "button-registered" : "button-primary"}`} disabled={busy || (!registered && (closed || remaining === 0))} onClick={onToggle}>{busy ? "Saving…" : registered ? "Deregister" : "Register"}</button></div>
        </div>
      </div>
    </article>
  );
}

function EventBrowserControls({ query, onQuery, filter, onFilter, sort, onSort, layout, onLayout, count, compact = false }) {
  return (
    <div className={`browser-controls ${compact ? "controls-compact" : ""}`}>
      <div className="section-heading browser-heading">
        <div><span className="section-kicker">{compact ? "YOUR LIST" : "EXPLORE THE DIRECTORY"}</span><h2>{compact ? `${count} ${count === 1 ? "event" : "events"}` : "Find your people."}</h2><p>{compact ? "Sort, search, and keep your campus plans in reach." : "A little curiosity goes a long way. What sounds good?"}</p></div>
        {!compact && <span className="results-pill">{count} {count === 1 ? "event" : "events"}</span>}
      </div>
      <div className="browse-toolbar">
        <label className="search-field browse-search"><span aria-hidden="true">⌕</span><input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Search events or organizer ID" aria-label="Search events" />{query && <button onClick={() => onQuery("")} aria-label="Clear search">×</button>}</label>
        <div className="browse-filters" role="group" aria-label="Filter events">
          <button className={filter === "all" ? "filter-active" : ""} onClick={() => onFilter("all")}>Everything</button>
          <button className={filter === "open" ? "filter-active" : ""} onClick={() => onFilter("open")}>Open seats</button>
          <button className={filter === "registered" ? "filter-active" : ""} onClick={() => onFilter("registered")}>Registered</button>
        </div>
        <label className="sort-select"><span>Sort</span><select aria-label="Sort events" value={sort} onChange={(event) => onSort(event.target.value)}><option value="popular">Most popular</option><option value="available">Most seats</option><option value="az">A to Z</option></select></label>
        <div className="layout-switch" aria-label="Event layout"><button className={layout === "grid" ? "layout-active" : ""} aria-label="Grid layout" onClick={() => onLayout("grid")}>▦</button><button className={layout === "list" ? "layout-active" : ""} aria-label="List layout" onClick={() => onLayout("list")}>☷</button></div>
      </div>
    </div>
  );
}

function IdentityPrompt({ role }) {
  return <div className="identity-prompt"><span>◎</span><div><strong>Add your {role} UUID to get started</strong><small>Use the profile field in the left sidebar to load your live {role === "organizer" ? "events and roster" : "registrations"}.</small></div></div>;
}

function OrganizerEventRow({ event, count, onRoster, onEdit }) {
  const capacity = Number(event.capacity) || 0;
  const fill = capacity ? Math.min(100, count / capacity * 100) : 0;
  return <div className="mini-event-row"><div className={`mini-event-mark cover-${hashTitle(event.title) % 4}`}>{eventMonogram(event.title)}</div><div className="mini-event-info"><strong>{event.title}</strong><div><span>{count} / {capacity} registered</span><span className="mini-progress"><i style={{ width: `${fill}%` }} /></span></div></div><button className="mini-row-action" aria-label={`View roster for ${event.title}`} onClick={onRoster}>↗</button><button className="mini-row-action" aria-label={`Edit ${event.title}`} onClick={onEdit}>✎</button></div>;
}

function hashTitle(title) {
  return [...title].reduce((hash, character) => hash + character.charCodeAt(0), 0);
}

function eventMonogram(title) {
  return title.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "CC";
}

function shortId(id) {
  if (!id) return "Unknown organizer";
  return `${id.slice(0, 8)} ··· ${id.slice(-4)}`;
}

function formatRelative(value) {
  if (!value) return "recently";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "recently";
  const days = Math.floor((Date.now() - date.getTime()) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function StatusBadge({ status }) {
  const normalized = String(status || "unknown").toLowerCase();
  return <span className={`status-badge ${isClosed(normalized) ? "badge-closed" : "badge-open"}`}><i />{normalized}</span>;
}

function EventEditor({ event, busy, onCancel, onSave }) {
  const [title, setTitle] = useState(event?.title || "");
  const [capacity, setCapacity] = useState(event?.capacity ?? 50);
  const [status, setStatus] = useState(event?.status || "open");
  const [formError, setFormError] = useState("");

  function submit(formEvent) {
    formEvent.preventDefault();
    if (!title.trim()) {
      setFormError("Enter an event title.");
      return;
    }
    const numericCapacity = Number(capacity);
    if (!Number.isInteger(numericCapacity) || numericCapacity < 1) {
      setFormError("Capacity must be a positive whole number.");
      return;
    }
    setFormError("");
    onSave({ id: event?.id, title: title.trim(), capacity: numericCapacity, status });
  }

  return (
    <form className="drawer-body editor-form" onSubmit={submit}>
      <div className="field-group"><label htmlFor="event-title">Event title</label><input id="event-title" required maxLength="160" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Campus makers night" /></div>
      <div className="field-group"><label htmlFor="event-capacity">Seat capacity</label><input id="event-capacity" type="number" min="1" step="1" required value={capacity} onChange={(e) => setCapacity(e.target.value)} /></div>
      {event && <div className="field-group"><label htmlFor="event-status">Registration status</label><select id="event-status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Open</option><option value="closed">Closed</option><option value="archived">Archived</option></select></div>}
      <div className="schema-note"><strong>Using your current schema</strong><p>Only title, seat capacity, organizer UUID, and status are stored. No event date, venue, or description columns were provided.</p></div>
      {formError && <p className="field-error" role="alert">{formError}</p>}
      <div className="form-actions"><button type="button" className="button button-quiet" onClick={onCancel}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? "Saving…" : event ? "Save changes" : "Publish event"}</button></div>
    </form>
  );
}

function LoadingState() {
  return <div className="loading-state" role="status"><span className="spinner" />Loading live event data…</div>;
}

function EmptyState({ title, body, actionLabel, onAction }) {
  return <div className="empty-state"><span className="empty-icon">✳</span><h3>{title}</h3><p>{body}</p>{actionLabel && onAction && <button className="button button-primary empty-action" onClick={onAction}>{actionLabel} <span>→</span></button>}</div>;
}

export default App;
