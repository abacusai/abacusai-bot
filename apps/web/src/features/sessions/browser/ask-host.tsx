import { splitServerAddress } from "@abacus-ai/contract/contract/servers";
import type { BrowserPermissionRequest } from "@abacus-ai/contract/contracts";
import {
  type ConversationKey,
  conversationRefFromKey,
} from "@abacus-ai/contract/conversation-scope";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { type CSSProperties, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { followNotice } from "#renderer/data/queries/notices";
import { failureText } from "#renderer/lib/error-text";
import { Button } from "#renderer/ui/button";
import { Input } from "#renderer/ui/input";

import { useSessionsTransport } from "../data/queries";

/** The chat an ask belongs to, or null for one not tied to a saved chat. */
const sessionOf = (key: ConversationKey): string | null => {
  const ref = conversationRefFromKey(key);
  return ref?.kind === "session" ? ref.sessionId : null;
};

export const BrowserAskHost = () => {
  const { t } = useTranslation();
  const transport = useSessionsTransport();
  const navigate = useNavigate();
  const openChat = useRouterState({
    select: (state) =>
      /^\/sessions\/([^/?#]+)/.exec(state.location.pathname)?.[1] ?? null,
  });
  const [asks, setAsks] = useState<BrowserPermissionRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    followNotice(
      "browser",
      transport,
      (event) => {
        if (event.type === "snapshot") setAsks(event.permissionRequests);
        if (event.type === "permission-request")
          setAsks((s) =>
            s.some((r) => r.requestId === event.request.requestId)
              ? s
              : [...s, event.request]
          );
        if (event.type === "permission-cleared")
          setAsks((s) => s.filter((r) => r.requestId !== event.requestId));
      },
      abort.signal
    );
    return () => abort.abort();
  }, [transport]);
  // The open chat's own ask first.
  const ask =
    asks.find((r) => sessionOf(r.conversationKey) === openChat) ?? asks[0];
  if (!ask) return null;
  const respond = async (decision: "allow" | "deny" | "session" | "always") => {
    try {
      await transport.client.browser.permissions.respond({
        requestId: ask.requestId,
        conversationKey: ask.conversationKey,
        decision,
      });
      setAsks((s) => s.filter((r) => r.requestId !== ask.requestId));
    } catch (e) {
      setError(failureText(e));
    }
  };
  // A server's card or form shows only in its own chat; from anywhere else
  // it is a small notice that opens that chat, never a card over this one.
  const askChat = sessionOf(ask.conversationKey);
  if (
    (ask.serverForm != null || ask.remoteServer != null) &&
    askChat != null &&
    askChat !== openChat
  )
    return (
      <section
        role="status"
        data-notice
        className="bg-popover text-popover-foreground fixed top-14 right-6 z-50 flex max-w-sm items-center gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg"
      >
        <span>
          {t("servers.ask.elsewhere", {
            chat: ask.remoteChat ?? t("servers.ask.anotherChat"),
          })}
        </span>
        <Button
          size="sm"
          onClick={() =>
            void navigate({
              to: "/sessions/$sessionId",
              params: { sessionId: askChat },
            })
          }
        >
          {t("servers.ask.openChat")}
        </Button>
      </section>
    );
  if (ask.serverForm)
    return (
      <ServerFormCard
        key={ask.requestId}
        ask={ask}
        done={() =>
          setAsks((s) => s.filter((r) => r.requestId !== ask.requestId))
        }
      />
    );
  // The chat is named: a card from a chat in the background must not read
  // as this one's.
  const askTitle =
    ask.remoteServer == null
      ? ""
      : ask.remoteChat
        ? t("servers.ask.titleChat", {
            name: ask.remoteServer,
            chat: ask.remoteChat,
          })
        : t("servers.ask.title", { name: ask.remoteServer });
  if (ask.remoteServer != null)
    return (
      <section
        role="dialog"
        aria-label={askTitle}
        data-notice
        className="bg-popover text-popover-foreground fixed right-6 bottom-6 z-50 flex max-w-md flex-col gap-3 rounded-xl border p-4 shadow-lg"
      >
        <h2 className="font-semibold">{askTitle}</h2>
        <p>{t("servers.ask.detail", { address: ask.summary })}</p>
        {ask.remoteHostKey ? (
          <p className="text-muted-foreground font-mono text-xs break-all">
            {t("servers.form.fingerprint", {
              fingerprint: ask.remoteHostKey,
            })}
          </p>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void respond("allow")}>
            {t("servers.ask.allow")}
          </Button>
          <Button variant="outline" onClick={() => void respond("deny")}>
            {t("servers.ask.deny")}
          </Button>
        </div>
      </section>
    );
  return (
    <section
      role="dialog"
      aria-label={
        ask.site != null
          ? t("sessions.browser.site.title", { site: ask.site })
          : t("sessions.browser.permission")
      }
      data-notice
      className="bg-popover text-popover-foreground fixed right-6 bottom-6 z-50 flex max-w-md flex-col gap-3 rounded-xl border p-4 shadow-lg"
    >
      <h2 className="font-semibold">
        {ask.site != null
          ? t("sessions.browser.site.title", { site: ask.site })
          : t("sessions.browser.permission")}
      </h2>
      <p>{ask.summary}</p>
      {error ? <p role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {(ask.site != null
          ? // A site's sign-in: this chat, for good, or no.
            (["allow", "always", "deny"] as const)
          : (["allow", "deny", "session", "always"] as const)
        ).map((decision) => (
          <Button
            key={decision}
            variant={decision === "allow" ? "default" : "outline"}
            onClick={() => void respond(decision)}
          >
            {t(
              ask.site != null
                ? `sessions.browser.site.${decision}`
                : `sessions.browser.${decision}`
            )}
          </Button>
        ))}
      </div>
    </section>
  );
};

/**
 * server_add's form: the user types a server and its password or key here,
 * never in the chat. Saving signs in first; a problem shows on the form.
 */
const ServerFormCard = ({
  ask,
  done,
}: {
  ask: BrowserPermissionRequest;
  done: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const transport = useSessionsTransport();
  const preset = ask.serverForm ?? {};
  const [name, setName] = useState(preset.name ?? "");
  const [host, setHost] = useState(preset.host ?? "");
  const [port, setPort] = useState(String(preset.port ?? 22));
  const [user, setUser] = useState(preset.user ?? "");
  const [password, setPassword] = useState("");
  const [key, setKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyFocused, setKeyFocused] = useState(false);
  // After the first sign-in: the host key (and the server it would replace)
  // for the user to check before anything is saved.
  const [confirm, setConfirm] = useState<{
    fingerprint: string;
    replaces?: string;
    changedFrom?: string;
  } | null>(null);
  // A pasted "ssh root@host -p 2222" (or user@host, host:port, a URL) fills
  // in User and Port, leaving only the address.
  const splitAddress = () => {
    const address = splitServerAddress(host);
    const next = {
      host: address.host,
      user: address.user ?? user,
      port: address.port != null ? String(address.port) : port,
    };
    setHost(next.host);
    setUser(next.user);
    setPort(next.port);
    return next;
  };
  const answer = async (save: boolean, trust?: string) => {
    const fields = save ? splitAddress() : { host, user, port };
    const portNumber = Number(fields.port);
    if (
      save &&
      !(Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535)
    ) {
      setProblem(t("servers.errors.port"));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const { problem } = await transport.client.servers.answerForm({
        requestId: ask.requestId,
        conversationKey: ask.conversationKey,
        server: save
          ? {
              name,
              host: fields.host,
              port: portNumber,
              user: fields.user,
              // Both may be given: the key signs in, the password is for sudo.
              ...(key.trim()
                ? { key, ...(passphrase ? { secret: passphrase } : {}) }
                : {}),
              ...(password ? { password } : {}),
            }
          : null,
        ...(trust ? { trust } : {}),
      });
      if (problem?.kind === "confirm")
        setConfirm({
          fingerprint: problem.fingerprint ?? "",
          ...(problem.replaces ? { replaces: problem.replaces } : {}),
          ...(problem.changedFrom ? { changedFrom: problem.changedFrom } : {}),
        });
      else if (problem) {
        // Back to the fields, where a wrong password can be put right.
        setConfirm(null);
        setProblem(
          // A known failure in the user's language; an unforeseen one as SSH said it.
          i18n.exists(`servers.errors.${problem.kind}`)
            ? t(`servers.errors.${problem.kind}`, {
                name,
                port: portNumber,
                message: problem.message,
              })
            : problem.message
        );
      } else done();
    } catch (e) {
      setProblem(failureText(e, "servers.errors.invalid"));
    }
    setBusy(false);
  };
  const field = (
    id: string,
    label: string,
    value: string,
    set: (value: string) => void,
    type = "text",
    onBlur?: () => void
  ) => (
    <label className="flex flex-col gap-1 text-sm" htmlFor={`server-${id}`}>
      {label}
      <Input
        id={`server-${id}`}
        type={type}
        autoComplete="off"
        value={value}
        onChange={(e) => set(e.target.value)}
        onBlur={onBlur}
      />
    </label>
  );
  return (
    <section
      role="dialog"
      aria-label={t("servers.form.title")}
      data-notice
      className="bg-popover text-popover-foreground fixed right-6 bottom-6 z-50 flex max-h-[80vh] w-96 max-w-[calc(100vw-3rem)] flex-col gap-3 overflow-y-auto rounded-xl border p-4 shadow-lg"
    >
      <h2 className="font-semibold">
        {confirm?.replaces
          ? t("servers.form.replaceTitle", { name })
          : confirm
            ? t("servers.form.trustTitle")
            : t("servers.form.title")}
      </h2>
      {host.trim() ? (
        <p className="font-mono text-lg font-semibold break-all">
          {user.trim() ? `${user.trim()}@` : ""}
          {host.trim()}
          {port && port !== "22" ? `:${port}` : ""}
        </p>
      ) : null}
      {confirm ? (
        <>
          {confirm.changedFrom ? (
            <p
              role="alert"
              className="border-destructive text-destructive rounded-md border p-2 text-sm font-semibold [overflow-wrap:anywhere]"
            >
              {t("servers.form.keyChanged", { old: confirm.changedFrom })}
            </p>
          ) : null}
          {confirm.replaces ? (
            <p className="text-sm">
              {t("servers.form.replaceFrom", { old: confirm.replaces })}
            </p>
          ) : null}
          <p className="text-muted-foreground font-mono text-xs break-all">
            {t("servers.form.fingerprint", {
              fingerprint: confirm.fingerprint,
            })}
          </p>
          {problem ? (
            <p role="alert" className="text-destructive text-sm">
              {problem}
            </p>
          ) : null}
          {confirm.changedFrom ? (
            // A changed key: going back is the default; saving is the exception.
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => setConfirm(null)}>
                {t("servers.form.back")}
              </Button>
              <Button
                variant="destructive"
                // Its fill at rest too: app.css keeps a .text-destructive button clear.
                className="bg-destructive/10! hover:bg-destructive/20! h-auto whitespace-normal"
                disabled={busy}
                onClick={() => void answer(true, confirm.fingerprint)}
              >
                {busy
                  ? t("servers.form.checking")
                  : t("servers.form.reinstalledSave")}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() => void answer(true, confirm.fingerprint)}
              >
                {busy
                  ? t("servers.form.checking")
                  : confirm.replaces
                    ? t("servers.form.replaceSave")
                    : t("servers.form.trustSave")}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm(null)}
              >
                {t("servers.form.back")}
              </Button>
            </div>
          )}
        </>
      ) : null}
      <div hidden={confirm != null} className="flex flex-col gap-3">
        {ask.summary ? (
          <p className="text-sm">
            <span className="text-muted-foreground">
              {t("servers.form.agentSays")}
            </span>{" "}
            {ask.summary}
          </p>
        ) : null}
        <p className="text-muted-foreground text-xs">
          {t("servers.form.private")}
        </p>
        {field("name", t("servers.form.name"), name, setName)}
        {field(
          "host",
          t("servers.form.host"),
          host,
          setHost,
          "text",
          () => void splitAddress()
        )}
        <div className="grid grid-cols-[1fr_6rem] gap-2">
          {field("user", t("servers.form.user"), user, setUser)}
          {field("port", t("servers.form.port"), port, setPort)}
        </div>
        {field(
          "password",
          key.trim()
            ? t("servers.form.sudoPassword")
            : t("servers.form.password"),
          password,
          setPassword,
          "password"
        )}
        <label className="flex flex-col gap-1 text-sm" htmlFor="server-key">
          {t("servers.form.key")}
          <textarea
            id="server-key"
            className="border-input bg-background min-h-16 rounded-md border px-2 py-1 font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" /* i18n-ignore: a key file's own first line */
            // Masked like a password unless it is being typed in.
            style={
              keyFocused
                ? undefined
                : ({ WebkitTextSecurity: "disc" } as CSSProperties)
            }
            onFocus={() => setKeyFocused(true)}
            onBlur={() => setKeyFocused(false)}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        {key.trim()
          ? field(
              "passphrase",
              t("servers.form.passphrase"),
              passphrase,
              setPassphrase,
              "password"
            )
          : null}
        {problem ? (
          <p role="alert" className="text-destructive text-sm">
            {problem}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={
              busy ||
              !name.trim() ||
              !host.trim() ||
              !user.trim() ||
              (!password && !key.trim())
            }
            onClick={() => void answer(true)}
          >
            {busy ? t("servers.form.checking") : t("servers.form.save")}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            {t("servers.form.cancel")}
          </Button>
        </div>
      </div>
    </section>
  );
};
