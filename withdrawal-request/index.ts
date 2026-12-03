
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const respond = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return respond({ error: "Method not allowed." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");

    if (!supabaseUrl || !anonKey) {
      return respond({ error: "Server configuration is incomplete." }, 500);
    }

    const authorization = req.headers.get("Authorization");

    if (!authorization) {
      return respond({ error: "Please sign in first." }, 401);
    }

    const supabase = createClient(supabaseUrl, anonKey, {
      global: {
        headers: { Authorization: authorization },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return respond({ error: "Your session is invalid. Please sign in again." }, 401);
    }

    let body: { amount?: unknown; reason?: unknown };

    try {
      body = await req.json();
    } catch {
      return respond({ error: "Please provide valid request details." }, 400);
    }

    const amount = Number(body.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
      return respond({ error: "Enter a valid withdrawal amount." }, 400);
    }

    if (amount > 100000000) {
      return respond({ error: "The requested amount is too large." }, 400);
    }

    const reason =
      typeof body.reason === "string"
        ? body.reason.trim().slice(0, 500)
        : null;

    const { data, error } = await supabase
      .from("withdrawal_requests")
      .insert({
        user_id: user.id,
        amount,
        reason,
        status: "pending",
      })
      .select("id, amount, status, created_at")
      .single();

    if (error) {
      console.error("Withdrawal request error:", error.message);
      return respond({
        error: "We could not record your request. Please try again later.",
      }, 400);
    }

    return respond({
      success: true,
      message:
        "Your request has been received for admin review. This is not confirmation that funds are available or that a payment has been approved.",
      request: data,
    }, 201);
  } catch (error) {
    console.error("Unexpected error:", error);
    return respond({ error: "An unexpected server error occurred." }, 500);
  }
});
