import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetchJson } from "@widgetizer/editor-ui/lib/apiFetch";
import { API_URL } from "@widgetizer/editor-ui/lib/config";
import Button from "@widgetizer/editor-ui/components/ui/Button.jsx";
import useToastStore from "@widgetizer/editor-ui/stores/toastStore";
import { clientLabel } from "../connect.js";

const CLAUDE_DOWNLOAD_URL = "https://claude.ai/download";
const RETRY_MS = 5000;

function openExternal(url) {
  if (window.electronUpdater?.openExternal) window.electronUpdater.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

function CopyBlock({ label, value }) {
  const { t } = useTranslation();
  const showToast = useToastStore((state) => state.showToast);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      showToast(t("appSettings.assistant.connect.copied"), "success");
    } catch {
      showToast(t("appSettings.assistant.connect.copyFailed"), "error");
    }
  };
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-600">{label}</span>
        <button type="button" onClick={copy} className="text-xs font-medium text-pink-600 hover:text-pink-700">
          {t("appSettings.assistant.connect.copy")}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-800">
        {value}
      </pre>
    </div>
  );
}

function Section({ title, children }) {
  return (
    <section className="space-y-3 rounded-md border border-slate-200 px-4 py-4">
      <h4 className="text-sm font-medium text-slate-800">{title}</h4>
      {children}
    </section>
  );
}

/** One line per verified connection, naming the client that actually connected. */
export function connectedSummary(sessions, t) {
  const names = [...new Set(sessions.map((session) => clientLabel(session.client?.name)).filter(Boolean))];
  if (sessions.length === 0) return null;
  return names.length > 0
    ? t("appSettings.assistant.status.connected", { names: names.join(", ") })
    : t("appSettings.assistant.status.connectedUnnamed");
}

function ClaudeSection({ extension, dataRoot, needsUpdate }) {
  const { t } = useTranslation();
  const showToast = useToastStore((state) => state.showToast);
  const desktop = window.electronAssistant;
  const [handoff, setHandoff] = useState(null);
  const [installed, setInstalled] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    desktop?.claudeInstalled?.().then(
      (value) => !cancelled && setInstalled(value),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  const connect = async () => {
    if (!desktop?.openExtension || busy) return;
    setBusy(true);
    try {
      const { result } = await desktop.openExtension();
      // "busy" is a repeated click inside the short pause; the first click's answer stands.
      if (result !== "busy") setHandoff(result === "opened" ? "opened" : "failed");
    } catch {
      setHandoff("failed");
    } finally {
      setBusy(false);
    }
  };

  const showFile = async () => {
    try {
      const { result } = await desktop.showExtension();
      if (result !== "shown" && result !== "busy") showToast(t("appSettings.assistant.connect.claude.showFailed"), "error");
    } catch {
      showToast(t("appSettings.assistant.connect.claude.showFailed"), "error");
    }
  };

  const label = needsUpdate ? t("appSettings.assistant.connect.claude.update") : t("appSettings.assistant.connect.claude.connect");
  // Opening the file works where Claude claims .mcpb files (macOS). Windows' Claude
  // app doesn't, and Windows then shows its own app picker, so there dragging leads.
  const canOpen = Boolean(desktop?.openExtension) && desktop.platform !== "win32";
  const canDrag = Boolean(desktop?.startExtensionDrag);
  const showSteps = canDrag && (!canOpen || handoff === "failed");

  return (
    <Section title={t("appSettings.assistant.connect.claude.title")}>
      <p className="text-sm text-slate-500">
        {canOpen || !canDrag ? t("appSettings.assistant.connect.claude.description") : t("appSettings.assistant.connect.claude.descriptionDrag")}
      </p>
      {!extension ? (
        <p className="text-sm text-slate-500">{t("appSettings.assistant.connect.claude.unavailable")}</p>
      ) : canOpen ? (
        <Button onClick={connect} loading={busy}>
          {label}
        </Button>
      ) : canDrag ? null : (
        <a
          href={API_URL(extension.download)}
          download="widgetizer.mcpb"
          className="inline-flex items-center rounded-md bg-pink-600 px-4 py-2 text-sm font-medium text-white hover:bg-pink-700"
        >
          {needsUpdate ? t("appSettings.assistant.connect.claude.updateDownload") : t("appSettings.assistant.connect.claude.download")}
        </a>
      )}
      {installed === false && (
        <p className="text-sm text-amber-800">
          {t("appSettings.assistant.connect.claude.notInstalled")}{" "}
          <button type="button" className="font-medium underline" onClick={() => openExternal(CLAUDE_DOWNLOAD_URL)}>
            {t("appSettings.assistant.connect.claude.getClaude")}
          </button>
        </p>
      )}
      {handoff === "opened" && <p className="text-sm text-slate-600">{t("appSettings.assistant.connect.claude.opened")}</p>}
      {handoff === "failed" && <p className="text-sm text-amber-800">{t("appSettings.assistant.connect.claude.failed")}</p>}
      {extension && showSteps && (
        <div className="space-y-3 text-sm text-slate-700">
          <ol className="list-decimal space-y-1 pl-5">
            <li>{t("appSettings.assistant.connect.claude.stepOpen")}</li>
            <li>{needsUpdate ? t("appSettings.assistant.connect.claude.stepDragUpdate") : t("appSettings.assistant.connect.claude.stepDrag")}</li>
            <li>{t("appSettings.assistant.connect.claude.stepInstall")}</li>
          </ol>
          <div
            draggable
            onDragStart={(event) => {
              event.preventDefault();
              desktop.startExtensionDrag();
            }}
            title={t("appSettings.assistant.connect.claude.dragHint")}
            className="flex cursor-grab items-center gap-3 rounded-md border-2 border-dashed border-pink-300 bg-pink-50 px-4 py-3 active:cursor-grabbing"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded bg-pink-600 font-mono text-[10px] font-bold text-white">MCPB</span>
            <span>
              <span className="block font-medium text-slate-800">widgetizer.mcpb</span>
              <span className="block text-xs text-slate-500">{t("appSettings.assistant.connect.claude.dragHint")}</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {desktop?.showExtension && (
              <Button variant="secondary" onClick={showFile}>
                {t("appSettings.assistant.connect.claude.showFile")}
              </Button>
            )}
            {installed === null && (
              <Button variant="secondary" onClick={() => openExternal(CLAUDE_DOWNLOAD_URL)}>
                {t("appSettings.assistant.connect.claude.getClaude")}
              </Button>
            )}
          </div>
        </div>
      )}
      {extension && !desktop && <p className="text-sm text-slate-600">{t("appSettings.assistant.connect.claude.manual")}</p>}
      {extension?.needsDataRoot && dataRoot && (
        <div className="space-y-2">
          <p className="text-sm text-slate-600">{t("appSettings.assistant.connect.claude.dataRoot")}</p>
          <CopyBlock label={t("appSettings.assistant.connect.other.dataRoot")} value={dataRoot} />
        </div>
      )}
    </Section>
  );
}

/**
 * How to connect each kind of assistant. Shown only while access is on, since an
 * assistant can't connect otherwise.
 */
export default function AssistantConnect({ status }) {
  const { t } = useTranslation();
  const [info, setInfo] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    const load = () =>
      apiFetchJson("/api/assistant/connect").then(
        (next) => !cancelled && setInfo(next),
        // A passing failure isn't "unavailable"; try again shortly.
        () => {
          if (!cancelled) timer = setTimeout(load, RETRY_MS);
        },
      );
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  if (!info) return null;

  const outdated = status.sessions.filter((session) => session.outdated);
  const needsUpdate = outdated.length > 0 || status.refusal?.update === "connection";
  const { details } = info;

  return (
    <div className="space-y-4">
      {status.refusal?.update === "connection" && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t("appSettings.assistant.connect.refusedOld")}
        </div>
      )}
      {status.refusal?.update === "app" && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t("appSettings.assistant.connect.refusedNew")}
        </div>
      )}
      {outdated.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t("appSettings.assistant.connect.outdated", { version: status.relayVersion })}
        </div>
      )}

      <ClaudeSection extension={info.extension} dataRoot={info.dataRoot} needsUpdate={needsUpdate} />

      <Section title={t("appSettings.assistant.connect.codex.title")}>
        {details ? (
          <>
            <p className="text-sm text-slate-500">{t("appSettings.assistant.connect.codex.description")}</p>
            <CopyBlock label={t("appSettings.assistant.connect.codex.command")} value={details.command} />
            <CopyBlock label={t("appSettings.assistant.connect.codex.args")} value={details.args.join("\n")} />
            <p className="text-sm text-slate-500">{t("appSettings.assistant.connect.codex.cli")}</p>
            <CopyBlock
              label={
                details.shell === "powershell"
                  ? t("appSettings.assistant.connect.codex.cliLabelPowerShell")
                  : t("appSettings.assistant.connect.codex.cliLabel")
              }
              value={details.codexCommand}
            />
          </>
        ) : (
          <p className="text-sm text-slate-500">{t("appSettings.assistant.connect.unavailable")}</p>
        )}
      </Section>

      <Section title={t("appSettings.assistant.connect.other.title")}>
        {details ? (
          <>
            <p className="text-sm text-slate-500">{t("appSettings.assistant.connect.other.description")}</p>
            <CopyBlock label={t("appSettings.assistant.connect.other.json")} value={details.json} />
            {info.dataRoot && <CopyBlock label={t("appSettings.assistant.connect.other.dataRoot")} value={info.dataRoot} />}
          </>
        ) : (
          <p className="text-sm text-slate-500">{t("appSettings.assistant.connect.unavailable")}</p>
        )}
      </Section>
    </div>
  );
}
