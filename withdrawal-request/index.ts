
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const respond = (
  body: Record<string, unknown>,
  status = 200
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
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
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return respond({
        error: "Server configuration is incomplete.",
      }, 500);
    }

    const authorization = req.headers.get("Authorization");

    if (!authorization) {
      return respond({ error: "Please sign in first." }, 401);
    }

    // Verify the customer's identity.
    const userClient = createClient(supabaseUrl, anonKey, {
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
    } = await userClient.auth.getUser();

    if (authError || !user) {
      return respond({
        error: "Your session is invalid. Please sign in again.",
      }, 401);
    }

    let body: {
      amount?: unknown;
      reason?: unknown;
    };

    try {
      body = await req.json();
    } catch {
      return respond({
        error: "Please provide valid request details.",
      }, 400);
    }

    const amount = Number(body.amount);

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > 100000000 ||
      Math.round(amount * 100) !== amount * 100
    ) {
      return respond({
        error: "Enter a valid withdrawal amount with no more than two decimal places.",
      }, 400);
    }

    const reason =
      typeof body.reason === "string"
        ? body.reason.trim().slice(0, 500) || null
        : null;

    // Use server-side credentials only after verifying the customer.
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    // Record the withdrawal request as pending.
    const { data: request, error: insertError } = await admin
      .from("withdrawal_requests")
      .insert({
        user_id: user.id,
        amount,
        reason,
        status: "pending",
      })
      .select("id, amount, reason, status, created_at")
      .single();

    if (insertError || !request) {
      console.error("Withdrawal insert failed:", insertError);
      return respond({
        error: "We could not record your request. Please try again later.",
      }, 500);
    }

    // Find administrators.
    const { data: administrators, error: adminError } = await admin
      .from("profiles")
      .select("id")
      .eq("role", "admin");

    if (adminError) {
      console.error("Administrator lookup failed:", adminError);
    } else if (administrators && administrators.length > 0) {
      // Notify administrators through their FARMARMS inbox.
      const messages = administrators.map((administrator) => ({
        user_id: administrator.id,
        title: "New withdrawal request",
        message:
          `A customer has submitted a withdrawal request for GH₵${amount.toFixed(2)}. ` +
          `Request ID: ${request.id}. Please review it in the admin dashboard.`,
      }));

      const { error: inboxError } = await admin
        .from("inbox_messages")
        .insert(messages);

      if (inboxError) {
        console.error("Admin inbox notification failed:", inboxError);
      }
    }

    return respond({
      success: true,
      message:
        "Your withdrawal request has been received and is pending administrator review. Submission does not confirm available funds or approve a payout.",
      request,
    }, 201);

  } catch (error) {
    console.error("Withdrawal function error:", error);

    return respond({
      error: "An unexpected server error occurred.",
    }, 500);
  }
});
