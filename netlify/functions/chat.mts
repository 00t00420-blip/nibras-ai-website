/**
 * Netlify Function — POST /api/chat
 *
 * Every AI request from the site goes through this function. It reads the NanoRouter
 * key from the NROUTER_API_KEY environment variable, calls NanoRouter from the server,
 * and streams the reply back. The key never reaches the browser.
 *
 * All of the logic lives in `src/server/`, so local development (which uses the
 * Next.js route in `src/app/api/chat/route.ts`) runs exactly the same code.
 */
import { handleChatRequest } from "../../src/server/chat-handler";

export default async function chat(request: Request): Promise<Response> {
  return handleChatRequest(request);
}

export const config = {
  path: "/api/chat",
  // Enforced by Netlify's network before this code runs: each visitor (by IP
  // address) may send at most 20 requests per 60 seconds; extra requests get a
  // 429 response. Netlify reads this object at build time, so the values must be
  // written here literally — they cannot come from environment variables.
  rateLimit: {
    windowLimit: 20,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
