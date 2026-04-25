import { UiPath, AuthenticationError } from '@uipath/uipath-typescript/core';
import type { UiPathSDKConfig } from '@uipath/uipath-typescript/core';
import { loadConfig } from '../config';

let sdkPromise: Promise<UiPath> | null = null;

/**
 * SDK construction chooses one of three paths based on what env vars are set:
 *
 *   1. Secret (PAT)       — VITE_UIPATH_SECRET + base/org/tenant
 *   2. OAuth (External)   — VITE_UIPATH_CLIENT_ID + redirect + scope + base/org/tenant
 *   3. Managed (meta tag) — no auth env vars; UiPath Apps injects identity at page load
 *
 * All three end with a single `await sdk.initialize()` so callers don't need to branch.
 */
function buildSdk(): UiPath {
  const { auth } = loadConfig();

  if (auth.secret && auth.baseUrl && auth.orgName && auth.tenantName) {
    return new UiPath({
      baseUrl: auth.baseUrl,
      orgName: auth.orgName,
      tenantName: auth.tenantName,
      secret: auth.secret,
    } satisfies UiPathSDKConfig);
  }

  if (auth.clientId && auth.redirectUri && auth.scope && auth.baseUrl && auth.orgName && auth.tenantName) {
    return new UiPath({
      baseUrl: auth.baseUrl,
      orgName: auth.orgName,
      tenantName: auth.tenantName,
      clientId: auth.clientId,
      redirectUri: auth.redirectUri,
      scope: auth.scope,
    } satisfies UiPathSDKConfig);
  }

  return new UiPath();
}

export async function getSdk(): Promise<UiPath> {
  if (!sdkPromise) {
    sdkPromise = (async () => {
      const sdk = buildSdk();
      await sdk.initialize();
      return sdk;
    })();
  }
  return sdkPromise;
}

export async function getAuthToken(): Promise<string> {
  const sdk = await getSdk();
  const token = sdk.getToken();
  if (!token) {
    throw new AuthenticationError({ message: 'UiPath SDK is not authenticated' });
  }
  return token;
}

export async function getBaseUrl(): Promise<string> {
  const sdk = await getSdk();
  return sdk.config.baseUrl.replace(/\/$/, '');
}

export async function getOrgTenantPath(): Promise<string> {
  const sdk = await getSdk();
  return `${sdk.config.orgName}/${sdk.config.tenantName}`;
}

export function resetSdkForTests(): void {
  sdkPromise = null;
}
