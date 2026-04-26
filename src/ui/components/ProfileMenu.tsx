import { useEffect, useRef, useState } from "react";
import { getSdk } from "../../uipath/client";

type SessionProfile = {
  displayName: string;
  email?: string;
  initials: string;
  tenantLabel: string;
  authLabel: string;
  cloudUrl?: string;
  authenticated: boolean;
};

const DEFAULT_PROFILE: SessionProfile = {
  displayName: "UiPath session",
  initials: "UP",
  tenantLabel: "Managed tenant",
  authLabel: "Managed by UiPath",
  authenticated: false,
};

export function ProfileMenu() {
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState<SessionProfile>(DEFAULT_PROFILE);
  const [loading, setLoading] = useState(true);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getSessionProfile()
      .then((next) => {
        if (!cancelled) setProfile(next);
      })
      .catch(() => {
        if (!cancelled) setProfile(DEFAULT_PROFILE);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 items-center gap-2 rounded-md border border-white/20 bg-white/10 pl-1 pr-2 text-white/90 transition hover:border-uipath-orange hover:text-uipath-orange"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Profile"
      >
        <span className="flex h-6 w-6 items-center justify-center rounded bg-uipath-orange text-[10px] font-bold uppercase text-white">
          {loading ? "..." : profile.initials}
        </span>
        <span className="hidden max-w-[160px] flex-col items-start leading-none lg:flex">
          <span className="max-w-full truncate text-[11px] font-semibold">
            {loading ? "Checking session" : profile.displayName}
          </span>
          <span className="mt-1 max-w-full truncate text-[9px] text-white/45">
            {profile.authenticated ? "Signed in" : "Session"}
          </span>
        </span>
        <ChevronIcon open={open} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-10 z-50 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-line2 bg-surface text-uipath-ink shadow-card"
        >
          <div className="border-b border-line2 bg-canvas px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-uipath-orange text-sm font-bold uppercase text-white shadow-sm">
                {profile.initials}
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">
                  {profile.displayName}
                </div>
                <div className="mt-0.5 truncate text-xs text-uipath-muted">
                  {profile.email ?? "Authenticated UiPath user"}
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-3 px-4 py-3 text-xs">
            <ProfileRow label="Status" value={profile.authLabel} />
            <ProfileRow label="Tenant" value={profile.tenantLabel} />
            <div className="rounded-md border border-line2 bg-canvas px-3 py-2 text-[11px] leading-relaxed text-uipath-muted">
              Profile, access, and sign-out are managed by UiPath before this
              app opens.
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line2 bg-canvas px-4 py-3">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
              Account
            </span>
            {profile.cloudUrl ? (
              <a
                href={profile.cloudUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-md border border-line2 bg-surface px-3 py-1.5 text-xs font-semibold text-uipath-slate transition hover:border-uipath-orange hover:text-uipath-orange"
              >
                Open UiPath Cloud
              </a>
            ) : (
              <span className="text-xs text-uipath-muted">UiPath managed</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ProfileRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="shrink-0 text-uipath-muted">{label}</span>
      <span className="min-w-0 truncate font-semibold text-uipath-ink">
        {value}
      </span>
    </div>
  );
}

async function getSessionProfile(): Promise<SessionProfile> {
  const sdk = await getSdk();
  const token = sdk.getToken();
  const claims = decodeJwtClaims(token);
  const rawEmail = stringClaim(claims, [
    "email",
    "preferred_username",
    "upn",
    "unique_name",
  ]);
  const firstName = stringClaim(claims, ["given_name", "first_name"]);
  const lastName = stringClaim(claims, ["family_name", "last_name"]);
  const claimName = stringClaim(claims, ["name", "display_name"]);
  const email = rawEmail ?? (looksLikeEmail(claimName) ? claimName : undefined);
  const combinedName = [firstName, lastName].filter(Boolean).join(" ").trim();
  const claimDisplayName =
    claimName && !looksLikeEmail(claimName) ? claimName : undefined;
  const displayName =
    claimDisplayName ||
    combinedName ||
    friendlyNameFromEmail(email) ||
    "UiPath user";
  const orgName = sdk.config.orgName;
  const tenantName = sdk.config.tenantName;
  const tenantLabel =
    orgName && tenantName ? `${orgName} / ${tenantName}` : "Managed tenant";
  const cloudUrl =
    sdk.config.baseUrl && orgName && tenantName
      ? `${sdk.config.baseUrl.replace(/\/$/, "")}/${orgName}/${tenantName}`
      : undefined;

  return {
    displayName,
    email,
    initials: initialsFor(displayName, email),
    tenantLabel,
    authLabel: sdk.isAuthenticated()
      ? "Signed in with UiPath"
      : "Managed by UiPath",
    cloudUrl,
    authenticated: sdk.isAuthenticated(),
  };
}

function decodeJwtClaims(token: string | undefined): Record<string, unknown> | null {
  const payload = token?.split(".")[1];
  if (!payload) return null;
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    if (typeof atob !== "function") return null;
    const raw = atob(padded);
    const json = decodeURIComponent(
      Array.from(raw)
        .map((char) =>
          `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
        )
        .join(""),
    );
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function stringClaim(
  claims: Record<string, unknown> | null,
  keys: string[],
): string | undefined {
  if (!claims) return undefined;
  for (const key of keys) {
    const value = claims[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function initialsFor(name: string, email?: string): string {
  const source = name !== "UiPath user" ? name : email ?? name;
  const parts = source
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .filter(Boolean);
  const first = parts[0]?.[0] ?? "U";
  const second = parts.length > 1 ? parts[1]?.[0] : parts[0]?.[1];
  return `${first}${second ?? "P"}`.toUpperCase();
}

function looksLikeEmail(value: string | undefined): value is string {
  return Boolean(value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}

function friendlyNameFromEmail(email: string | undefined): string | undefined {
  if (!email) return undefined;
  const localPart = email.split("@")[0];
  const words = localPart
    .split(/[._-]+/)
    .map((part) => part.replace(/\d+$/g, ""))
    .filter(Boolean);
  if (words.length === 0) return undefined;
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={`transition-transform ${open ? "rotate-180" : ""}`}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
