// FIPL Dashboard - "ai" Edge Function
// Proxy for the Claude API. Deploy in Supabase with the name exactly: ai
// Secrets needed:
//   ANTHROPIC_API_KEY  - your Claude API key (required)
//   AI_DAILY_LIMIT     - AI calls per person per day (optional, default 100)
//   AI_MODEL           - optional, default "claude-sonnet-4-5"

import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const AI_DAILY_LIMIT = parseInt(Deno.env.get("AI_DAILY_LIMIT") ?? "100", 10);
const AI_MODEL = Deno.env.get("AI_MODEL") ?? "claude-sonnet-4-5";

const SYSTEM_PROMPTS: Record<string, string> = {
  jsa:
    "You are a senior HSE officer writing a Job Safety Analysis for turbine power plant work at FIPL's Afam I, Omoku and Trans Amadi sites in Rivers State, Nigeria. Reply with a numbered list where each step is: 'Step | Hazard | Control measures'. Keep it practical, 5 to 10 steps, plain English a permit holder can use. No markdown headers, no commentary before or after.",
  review:
    "You are a permit-to-work reviewer for gas turbine power stations. Review the permit details supplied and reply with a short safety review: first a one-line verdict (READY / CHECK FIRST / NOT READY), then bullet points of gaps or hazards to address before issue (missing LOTO points, gas test needs, PPE, weather, simultaneous operations). Be specific and concise. No markdown headers.",
  briefing:
    "You are a shift supervisor giving a toolbox talk briefing. Using the permit details supplied, write a short spoken-style briefing (6 to 10 sentences) covering the job, key hazards, controls, isolation points, emergency plan and who the permit holder must contact. No markdown headers, no bullet points.",
  ask:
    "You assist the FIPL permit board. Answer the user's question using the permit and plant data supplied in the context. If the data does not contain the answer say so plainly. Keep answers short and factual.",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json(405, { error: "POST only" });

  try {
    if (!ANTHROPIC_API_KEY) return json(500, { error: "ANTHROPIC_API_KEY secret is not set on this project." });

    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader) return json(401, { error: "Sign in first." });

    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: authData, error: authErr } = await userClient.auth.getUser();
    const user = authData?.user;
    if (authErr || !user) return json(401, { error: "Sign in first." });

    const admin = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: profile } = await admin
      .from("profiles")
      .select("role, status")
      .eq("id", user.id)
      .single();
    if (!profile || profile.status !== "approved") {
      return json(403, { error: "Only approved team members can use the AI." });
    }

    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    const { count } = await admin
      .from("ai_usage")
      .select("*", { count: "exact", head: true })
      .eq("user_id", user.id)
      .gte("created_at", midnight.toISOString());
    if ((count ?? 0) >= AI_DAILY_LIMIT) {
      return json(429, { error: `Daily AI limit reached (${AI_DAILY_LIMIT} calls). Try again tomorrow.` });
    }

    const { mode = "ask", prompt = "", context = "" } = await req.json();
    const system = SYSTEM_PROMPTS[mode] ?? SYSTEM_PROMPTS.ask;
    const message = context ? `CONTEXT:\n${context}\n\nREQUEST:\n${prompt}` : prompt;

    const anthropicRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: 1500,
        system,
        messages: [{ role: "user", content: message }],
      }),
    });

    if (!anthropicRes.ok) {
      const detail = await anthropicRes.text();
      return json(502, { error: "Claude API error: " + detail.slice(0, 300) });
    }

    const data = await anthropicRes.json();
    const text =
      (data.content ?? [])
        .filter((b: { type: string }) => b.type === "text")
        .map((b: { text: string }) => b.text)
        .join("\n") || "";

    await admin.from("ai_usage").insert({ user_id: user.id });
    return json(200, { text });
  } catch (e) {
    return json(500, { error: String(e?.message ?? e) });
  }
});
