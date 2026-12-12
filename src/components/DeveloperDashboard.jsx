import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Eye, EyeOff, RefreshCw } from "lucide-react";
import appPackage from "../../package.json";
import { maxAttachmentMegabytes, maxProfilePhotoBytes } from "../constants.js";

const QUADCHAT_STARTED_AT = new Date("2026-06-01T10:02:08.000Z");

const applicationLimits = [
  ["Message", "2,500 characters"],
  ["General / voice upload", `${maxAttachmentMegabytes} MB`],
  ["Profile image", `${maxProfilePhotoBytes / (1024 * 1024)} MB`],
  ["Group-call title", "50 characters"],
  ["Signup requests", "5 per email / hour"],
  ["Create or invite calls", "10 per user / minute"],
  ["Join a group call", "10 per user / minute; 30 per call / minute"],
  ["LiveKit token / call lease", "60 seconds / 90 seconds"],
  ["Call invite", "Expires after 1 hour"],
  ["Companion sessions", "3 per user"],
  ["Companion connections / messages", "10 connections / minute; 12 messages / minute"],
  ["Spam / duplicate baseline", "3 messages / second; 3 matching messages / 60 seconds"],
  ["Profanity auto-mute", "24 hours"],
  ["Spam mute escalation", "10 seconds through 24 hours"]
];

function ageLabel() {
  const started = QUADCHAT_STARTED_AT;
  const now = new Date();
  let years = now.getUTCFullYear() - started.getUTCFullYear();
  let months = now.getUTCMonth() - started.getUTCMonth();
  let days = now.getUTCDate() - started.getUTCDate();
  if (days < 0) {
    months -= 1;
    days += new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  const parts = [
    years ? `${years} year${years === 1 ? "" : "s"}` : "",
    months ? `${months} month${months === 1 ? "" : "s"}` : "",
    days ? `${days} day${days === 1 ? "" : "s"}` : ""
  ].filter(Boolean);
  return parts.join(", ") || "0 days";
}

function StatTable({ rows }) {
  return (
    <dl className="developer-dashboard-table">
      {rows.map(([label, value], index) => (
        <div key={typeof label === "string" ? label : index}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ProviderMetricsChart({ history = [], series }) {
  const [hoveredPoint, setHoveredPoint] = useState(null);
  const [visibleSeries, setVisibleSeries] = useState({});
  const samples = history.slice(-288);
  if (!samples.length) return <p className="developer-dashboard-note">Collecting the first cloud metric sample…</p>;
  const displayedSeries = series.filter((metric) => visibleSeries[metric.key] !== false);
  const width = 760;
  const height = 260;
  const top = 18;
  const bottom = 50;
  const left = 72;
  const right = 18;
  const chartHeight = height - top - bottom;
  const valueMax = Math.max(1, ...displayedSeries.flatMap((metric) => samples.map((sample) => Number(sample[metric.key] || 0))));
  const yTicks = Array.from({ length: 6 }, (_, index) => (valueMax / 5) * index);
  const xTickCount = Math.min(6, samples.length);
  const xTickIndexes = Array.from({ length: xTickCount }, (_, index) => (
    xTickCount === 1 ? 0 : Math.round((index / (xTickCount - 1)) * (samples.length - 1))
  ));
  const pointX = (index) => left + (samples.length === 1 ? 0 : (index / (samples.length - 1)) * (width - left - right));
  const pointY = (value) => top + chartHeight - (value / valueMax) * chartHeight;
  const tickLabel = (value) => Number(value.toFixed(valueMax < 10 ? 1 : 0)).toLocaleString();
  return (
    <div className="developer-dashboard-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Cloud-stored service metrics history">
        {yTicks.map((value) => (
          <g key={value}>
            <line x1={left} x2={width - right} y1={pointY(value)} y2={pointY(value)} />
            <text textAnchor="end" x={left - 8} y={pointY(value) + 4}>{tickLabel(value)}</text>
          </g>
        ))}
        <line className="developer-dashboard-chart-axis" x1={left} x2={width - right} y1={top + chartHeight} y2={top + chartHeight} />
        <line className="developer-dashboard-chart-axis" x1={left} x2={left} y1={top} y2={top + chartHeight} />
        {displayedSeries.map((metric) => {
          const points = samples.map((sample, index) => {
            const value = Number(sample[metric.key] || 0);
            return `${pointX(index)},${pointY(value)}`;
          }).join(" ");
          return (
            <g key={metric.key}>
              <polyline fill="none" points={points} stroke={metric.color} strokeWidth="2.5" />
              {samples.map((sample, index) => {
                const value = Number(sample[metric.key] || 0);
                return (
                  <circle
                    cx={pointX(index)}
                    cy={pointY(value)}
                    fill={metric.color}
                    key={sample.at}
                    onMouseEnter={() => setHoveredPoint({ label: metric.label, value, at: sample.at })}
                    onMouseLeave={() => setHoveredPoint(null)}
                    r="5"
                  />
                );
              })}
            </g>
          );
        })}
        {xTickIndexes.map((index) => <text key={index} textAnchor="middle" x={pointX(index)} y={height - 25}>{new Date(samples[index].at).toLocaleTimeString()}</text>)}
        <text textAnchor="middle" x={(left + width - right) / 2} y={height - 4}>Time</text>
        <text textAnchor="middle" transform={`translate(15 ${(top + chartHeight / 2)}) rotate(-90)`}>Value</text>
      </svg>
      <fieldset className="developer-dashboard-chart-legend">
        <legend>Show graph data</legend>
        {series.map((metric) => (
          <label key={metric.key}>
            <input
              checked={visibleSeries[metric.key] !== false}
              onChange={() => setVisibleSeries((current) => ({ ...current, [metric.key]: current[metric.key] === false }))}
              type="checkbox"
            />
            <i style={{ background: metric.color }} />
            {metric.label}: {Number(samples[samples.length - 1][metric.key] || 0).toLocaleString()}
          </label>
        ))}
      </fieldset>
      <p className="developer-dashboard-chart-hover">
        {hoveredPoint
          ? `${hoveredPoint.label}: ${hoveredPoint.value.toLocaleString()} · ${new Date(hoveredPoint.at).toLocaleString()}`
          : displayedSeries.length ? "Hover a chart point to inspect its exact value." : "Select a data type above to show it on the graph."}
      </p>
      <p className="developer-dashboard-note">Cloud history samples every minute for every provider. This checklist only changes what is shown.</p>
    </div>
  );
}

function bytes(value) {
  if (value === null || value === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = Number(value);
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1; }
  return `${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`;
}

function date(value) {
  return value ? new Date(value).toLocaleString() : "—";
}

async function responseData(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const requestId = response.headers.get("x-vercel-id");
    return {
      error: response.status >= 500
        ? `The dashboard service returned a server error${requestId ? ` (Vercel request ${requestId})` : ""}.`
        : `The dashboard service returned an unexpected response (${response.status}).`
    };
  }
}

function SensitiveValue({ value }) {
  const [isRevealed, setIsRevealed] = useState(false);
  if (!value) return "—";
  return (
    <span className="developer-dashboard-sensitive">
      <code>{isRevealed ? value : "••••••••"}</code>
      <button
        aria-label={isRevealed ? "Hide sensitive value" : "Reveal sensitive value"}
        onClick={() => setIsRevealed((revealed) => !revealed)}
        title={isRevealed ? "Hide" : "Reveal"}
        type="button"
      >
        {isRevealed ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </span>
  );
}

function ProviderSection({ title, description, provider, connectionControls, children }) {
  return (
    <section className="developer-dashboard-section">
      <div className="developer-dashboard-section-heading">
        <div><h2>{title}</h2><p className="developer-dashboard-note">{description}</p></div>
        <span className={`developer-dashboard-status ${provider?.available ? "developer-dashboard-status--available" : ""}`}>
          {provider?.available ? "Connected" : "Not connected"}
        </span>
      </div>
      {connectionControls}
      {provider?.available ? children : <p className="developer-dashboard-note">{provider?.reason || "No data is available."}</p>}
    </section>
  );
}

function ProviderConnectionControls({ provider, connection, onChanged }) {
  const [token, setToken] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [message, setMessage] = useState("");
  const connected = connection?.connected === true;
  const isGithub = provider === "github";
  const identifierLabel = provider === "cloudflare" ? "Cloudflare account ID" : "Vercel project ID";

  async function request(url, options = {}) {
    const { auth } = await import("../../firebase.js");
    const idToken = await auth.currentUser?.getIdToken();
    const response = await fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${idToken || ""}` }
    });
    const data = await responseData(response);
    if (!response.ok) throw new Error(data?.error || "Could not update provider connection.");
    return data;
  }

  async function startGithub() {
    setIsBusy(true);
    setMessage("");
    try {
      const data = await request("/api/provider-connect?action=github", { method: "POST" });
      window.location.assign(data.authorizeUrl);
    } catch (error) {
      setMessage(error.message);
      setIsBusy(false);
    }
  }

  async function connectToken(event) {
    event.preventDefault();
    setIsBusy(true);
    setMessage("");
    try {
      await request(`/api/provider-connect?action=${provider}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(provider === "cloudflare" ? { token, accountId: identifier } : { token, projectId: identifier })
      });
      setToken("");
      setIdentifier("");
      setMessage("Connected securely.");
      onChanged();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setIsBusy(false);
    }
  }

  async function disconnect() {
    setIsBusy(true);
    setMessage("");
    try {
      await request(`/api/provider-connect?provider=${provider}`, { method: "DELETE" });
      setMessage("Disconnected.");
      onChanged();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="developer-dashboard-connection">
      <p className="developer-dashboard-note">
        {connected ? `Connected${connection.metadata?.login ? ` as ${connection.metadata.login}` : ""}${connection.connectedAt ? ` on ${date(connection.connectedAt)}` : ""}.` : connection?.error || "Not connected with the dashboard connection manager."}
      </p>
      {isGithub ? <button className="ghost-button" disabled={isBusy} onClick={startGithub} type="button">{isBusy ? "Opening GitHub…" : connected ? "Reconnect GitHub" : "Connect GitHub"}</button> : (
        <form className="developer-dashboard-connect-form" onSubmit={connectToken}>
          <input autoComplete="off" onChange={(event) => setIdentifier(event.target.value)} placeholder={identifierLabel} required value={identifier} />
          <input autoComplete="off" onChange={(event) => setToken(event.target.value)} placeholder={`${provider === "cloudflare" ? "Cloudflare" : "Vercel"} API token`} required type="password" value={token} />
          <button className="ghost-button" disabled={isBusy} type="submit">{isBusy ? "Connecting…" : connected ? "Replace connection" : "Connect"}</button>
        </form>
      )}
      {connected ? <button className="text-button" disabled={isBusy} onClick={disconnect} type="button">Disconnect</button> : null}
      {message ? <p className="developer-dashboard-note">{message}</p> : null}
    </div>
  );
}

export function DashboardRestricted() {
  return (
    <main className="developer-dashboard developer-dashboard--restricted">
      <div className="developer-dashboard-card">
        <p className="developer-dashboard-eyebrow">QuadChat</p>
        <h1>Access restricted to a developer account.</h1>
      </div>
    </main>
  );
}

export default function DeveloperDashboard() {
  const [liveStats, setLiveStats] = useState(null);
  const [liveStatsError, setLiveStatsError] = useState("");
  const [isLoadingStats, setIsLoadingStats] = useState(false);
  const [isApplyingDefaults, setIsApplyingDefaults] = useState(false);
  const [defaultsMessage, setDefaultsMessage] = useState("");
  const isLoadingStatsRef = useRef(false);
  const lastActivityRef = useRef(Date.now());

  const loadStats = useCallback(async () => {
    if (isLoadingStatsRef.current) return;
    isLoadingStatsRef.current = true;
    setIsLoadingStats(true);
    try {
      const { auth } = await import("../../firebase.js");
      const token = await auth.currentUser?.getIdToken();
      const response = await fetch("/api/dashboard-stats", { headers: { Authorization: `Bearer ${token || ""}` } });
      const data = await responseData(response);
      if (!response.ok) throw new Error(data.error || "Could not load live statistics.");
      setLiveStats(data);
      setLiveStatsError("");
    } catch (error) {
      setLiveStatsError(error.message || "Could not load live statistics.");
    } finally {
      isLoadingStatsRef.current = false;
      setIsLoadingStats(false);
    }
  }, []);

  const applyDefaultPreferences = useCallback(async () => {
    if (isApplyingDefaults) return;
    setIsApplyingDefaults(true);
    setDefaultsMessage("");
    try {
      const { auth } = await import("../../firebase.js");
      const token = await auth.currentUser?.getIdToken();
      const response = await fetch("/api/migrate-user-settings", {
        method: "POST",
        headers: { Authorization: `Bearer ${token || ""}` }
      });
      const data = await responseData(response);
      if (!response.ok) throw new Error(data.error || "Could not apply default preferences.");
      setDefaultsMessage(
        data.defaulted
          ? `Applied cloud defaults to ${data.defaulted} account${data.defaulted === 1 ? "" : "s"}.`
          : "Every account already has cloud preferences."
      );
      loadStats();
    } catch (error) {
      setDefaultsMessage(error.message || "Could not apply default preferences.");
    } finally {
      setIsApplyingDefaults(false);
    }
  }, [isApplyingDefaults, loadStats]);

  useEffect(() => {
    loadStats();
    const markActive = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ["pointerdown", "pointermove", "keydown", "scroll", "touchstart"];
    events.forEach((event) => window.addEventListener(event, markActive, { passive: true }));
    const refreshInterval = window.setInterval(() => {
      const recentlyActive = Date.now() - lastActivityRef.current < 60_000;
      if (!document.hidden && recentlyActive) loadStats();
    }, 60_000);
    return () => {
      window.clearInterval(refreshInterval);
      events.forEach((event) => window.removeEventListener(event, markActive));
    };
  }, [loadStats]);

  return (
    <main className="developer-dashboard">
      <header className="developer-dashboard-header">
        <div>
          <p className="developer-dashboard-eyebrow">Developer dashboard</p>
          <h1>QuadChat service overview</h1>
          <p>Live application and provider data, refreshed every minute while you are active. Provider credentials stay server-side and are never returned to the browser.</p>
        </div>
        <div>
          <button className="ghost-button symbol-action" disabled={isLoadingStats} onClick={loadStats} type="button" aria-label="Refresh dashboard"><RefreshCw size={16} aria-hidden="true" /> {isLoadingStats ? "Refreshing…" : "Refresh"}</button>
          <button className="ghost-button symbol-action" onClick={() => { window.location.href = "/"; }} type="button" aria-label="Back to QuadChat"><ArrowLeft size={16} aria-hidden="true" /> QuadChat</button>
        </div>
      </header>

      <section className="developer-dashboard-summary" aria-label="QuadChat summary">
        <article><span>Age</span><strong>{ageLabel()}</strong><small>Repository created June 1, 2026</small></article>
        <article><span>App version</span><strong>{appPackage.version}</strong><small>Current release</small></article>
        <article><span>Worker objects</span><strong>3</strong><small>Presence, pairing, companion relay</small></article>
        <article><span>Provider data</span><strong>{liveStats ? "Updated" : "Loading"}</strong><small>{liveStats ? new Date(liveStats.asOf).toLocaleTimeString() : "Fetching server-side"}</small></article>
      </section>

      <section className="developer-dashboard-section">
        <h2>Live service statistics</h2>
        {liveStatsError ? <p className="developer-dashboard-note">{liveStatsError}</p> : null}
        {!liveStats && !liveStatsError ? <p className="developer-dashboard-note">Loading live statistics…</p> : null}
        {liveStats ? <>
          <p className="developer-dashboard-note">Updated {new Date(liveStats.asOf).toLocaleString()}.</p>
          <p className="developer-dashboard-note">Provider graphs are stored as cloud samples every minute. Account totals remain in their relevant provider details.</p>
        </> : null}
      </section>

      {liveStats ? <>
        <ProviderSection title="Firebase" description="Authentication, Firestore, and Realtime Database application data." provider={{ available: true }}>
          <StatTable rows={[
            ["Project", <SensitiveValue value={liveStats.firebase.projectId} />], ["Users", String(liveStats.firebase.users)],
            ["Messages", String(liveStats.firebase.messages)], ["Configured calls", String(liveStats.firebase.configuredCalls)],
            ["Moderation records", `${liveStats.firebase.badMessages} profanity; ${liveStats.firebase.spamIncidents} spam`]
          ]} />
          <div className="settings-actions">
            <button className="ghost-button" disabled={isApplyingDefaults} onClick={applyDefaultPreferences} type="button">
              {isApplyingDefaults ? "Applying defaults…" : "Apply defaults to unmigrated accounts"}
            </button>
            <p className="developer-dashboard-note">Creates private cloud preferences only for accounts that do not have them. Default DM sound: Discord.</p>
            {defaultsMessage ? <p className="developer-dashboard-note">{defaultsMessage}</p> : null}
          </div>
          <ProviderMetricsChart history={liveStats.history} series={[
            { key: "messages", label: "Messages", color: "#a78bfa" },
            { key: "calls", label: "Calls", color: "#34d399" },
            { key: "moderation", label: "Moderation", color: "#f472b6" }
          ]} />
        </ProviderSection>

        <ProviderSection title="Cloudinary" description="Media storage, bandwidth, transformations, and credits." provider={liveStats.cloudinary}>
          <ProviderMetricsChart history={liveStats.history} series={[
            { key: "cloudinaryStorage", label: "Storage", color: "#60a5fa" },
            { key: "cloudinaryBandwidth", label: "Bandwidth", color: "#fbbf24" },
            { key: "media", label: "Resources", color: "#f97316" }
          ]} />
          <StatTable rows={[
            ["Cloud", <SensitiveValue value={liveStats.cloudinary.cloudName} />], ["Plan", liveStats.cloudinary.plan || "—"],
            ["Storage", `${bytes(liveStats.cloudinary.storage?.usage)} of ${bytes(liveStats.cloudinary.storage?.limit)}`],
            ["Bandwidth", `${bytes(liveStats.cloudinary.bandwidth?.usage)} of ${bytes(liveStats.cloudinary.bandwidth?.limit)}`],
            ["Requests", `${Number(liveStats.cloudinary.requests?.usage || 0).toLocaleString()} of ${Number(liveStats.cloudinary.requests?.limit || 0).toLocaleString()}`],
            ["Resources", `${Number(liveStats.cloudinary.resources?.usage || 0).toLocaleString()} of ${Number(liveStats.cloudinary.resources?.limit || 0).toLocaleString()}`],
            ["Credits", liveStats.cloudinary.credits?.usage ?? "—"]
          ]} />
        </ProviderSection>

        <ProviderSection title="LiveKit Cloud" description="Current group-call rooms and participants." provider={liveStats.livekit}>
          <ProviderMetricsChart history={liveStats.history} series={[
            { key: "livekitRooms", label: "Active rooms", color: "#34d399" },
            { key: "participants", label: "Participants", color: "#60a5fa" }
          ]} />
          <StatTable rows={[["Host", <SensitiveValue value={liveStats.livekit.host} />], ["Active rooms", String(liveStats.livekit.activeRooms)], ["Participants", String(liveStats.livekit.participants)]]} />
          {liveStats.livekit.rooms?.length ? <StatTable rows={liveStats.livekit.rooms.map((room) => [<SensitiveValue value={room.name} />, `${room.participants} participants · created ${date(room.createdAt)}`])} /> : <p className="developer-dashboard-note">No active rooms.</p>}
        </ProviderSection>

        <ProviderSection connectionControls={<ProviderConnectionControls connection={liveStats.connections?.cloudflare} onChanged={loadStats} provider="cloudflare" />} title="Cloudflare" description="Worker scripts and Turnstile configuration." provider={liveStats.cloudflare}>
          <ProviderMetricsChart history={liveStats.history} series={[
            { key: "cloudflareScripts", label: "Worker scripts", color: "#f97316" }
          ]} />
          <StatTable rows={[["Account", <SensitiveValue value={liveStats.cloudflare.accountName} />], ["Worker scripts", String(liveStats.cloudflare.workerScriptCount)], ["Turnstile", liveStats.cloudflare.turnstileConfigured ? "Configured" : "Not configured"]]} />
          {liveStats.cloudflare.workerScripts?.length ? <StatTable rows={liveStats.cloudflare.workerScripts.map((script) => [<SensitiveValue value={script.name} />, `Last modified ${date(script.modifiedAt)}`])} /> : null}
        </ProviderSection>

        <ProviderSection connectionControls={<ProviderConnectionControls connection={liveStats.connections?.vercel} onChanged={loadStats} provider="vercel" />} title="Vercel" description="Project details and five most recent deployments." provider={liveStats.vercel}>
          <ProviderMetricsChart history={liveStats.history} series={[
            { key: "vercelDeployments", label: "Recent deployments", color: "#60a5fa" }
          ]} />
          <StatTable rows={[["Project", <SensitiveValue value={liveStats.vercel.project} />], ["Framework", liveStats.vercel.framework || "—"]]} />
          {liveStats.vercel.latestDeployments?.length ? <StatTable rows={liveStats.vercel.latestDeployments.map((deployment) => [<SensitiveValue value={deployment.url} />, `${deployment.target} · ${deployment.state} · ${date(deployment.createdAt)}`])} /> : null}
        </ProviderSection>

        <ProviderSection connectionControls={<ProviderConnectionControls connection={liveStats.connections?.github} onChanged={loadStats} provider="github" />} title="GitHub Actions" description="Deployment workflow state and latest workflow run." provider={liveStats.github}>
          <ProviderMetricsChart history={liveStats.history} series={[
            { key: "githubWorkflows", label: "Workflows", color: "#a78bfa" }
          ]} />
          <StatTable rows={[["Repository", <SensitiveValue value={liveStats.github.repository} />], ...(liveStats.github.workflows || []).map((workflow) => [workflow.name, workflow.lastRun ? `${workflow.lastRun.conclusion || workflow.lastRun.status} · ${date(workflow.lastRun.createdAt)}` : workflow.state])]} />
        </ProviderSection>

        <ProviderSection title="PurgoMalum" description="Profanity moderation service." provider={liveStats.purgomalum}>
          <StatTable rows={[["Endpoint", <SensitiveValue value={liveStats.purgomalum.endpoint} />], ["Usage telemetry", liveStats.purgomalum.telemetry]]} />
        </ProviderSection>
      </> : null}

      <section className="developer-dashboard-section">
        <h2>Application limits</h2>
        <StatTable rows={applicationLimits} />
      </section>

    </main>
  );
}
