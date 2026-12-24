export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
export const FAKE_LOGIN = process.env.EXPO_PUBLIC_FAKE_LOGIN === "1";
