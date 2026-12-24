import { API_URL } from "./config";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

let currentToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
export const setApiToken = (t: string | null) => (currentToken = t);
export const setOnUnauthorized = (fn: (() => void) | null) => (onUnauthorized = fn);

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      method,
      headers: { "content-type": "application/json", ...(currentToken ? { authorization: `Bearer ${currentToken}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network", "인터넷 연결을 확인해 주세요.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && currentToken) onUnauthorized?.();
    throw new ApiError(res.status, data.error ?? "error", data.message ?? "잠시 후 다시 시도해 주세요.");
  }
  return data as T;
}

// ---- 타입 (백엔드 응답과 같게 유지) ----
export type Profile = { me: { id: string; name: string; notify: boolean; signedUp: boolean } };
export type Session = Profile & { token: string };
