
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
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

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return respond({ error: "Method not allowed." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const paystackSecret = Deno.env.get("PAYSTACK_SECRET_KEY");
    const callbackUrl = Deno.env.get("PAYSTACK_CALLBACK_URL");

    if (!supabaseUrl || !anonKey || !serviceKey || !paystackSecret) {
      return respond({ error: "Payment configuration is incomplete." }, 500);
    }

    const authorization = req.headers.get("Authorization");

    if (!authorization) {
      return respond({ error: "Please sign in first." }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const {
      data: { user },
      error: authError,
    } = await userClient.auth.getUser();

    if (authError || !user || !user.email) {
      return respond({ error: "Your session is invalid. Please sign in again." }, 401);
    }

    let body: { application_id?: unknown };

    try {
      body = await req.json();
    } catch {
      return respond({ error: "Invalid request details." }, 400);
    }

    const applicationId = body.application_id;

    if (
      typeof applicationId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(applicationId)
    ) {
      return respond({ error: "A valid application ID is required." }, 400);
    }

    const admin = createClient(supabaseUrl, serviceKey);

    const { data: application, error: applicationError } = await admin
      .from("applications")
      .select("id,user_id,amount,status,projects(name,terms_confirmed,minimum_amount)")
      .eq("id", applicationId)
      .single();

    if (
      applicationError ||
      !application ||
      application.user_id !== user.id
    ) {
      return respond({ error: "Application not found." }, 404);
    }

    const project = Array.isArray(application.projects)
      ? application.projects[0]
      : application.projects;

    const amount = Number(application.amount);

    if (
      application.status !== "submitted" ||
      !project ||
      project.terms_confirmed !== true ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount < Number(project.minimum_amount)
    ) {
      return respond({ error: "Application is not eligible for payment." }, 400);
    }

    const { data: existingPayment, error: existingPaymentError } = await admin
      .from("payments")
      .select("id")
      .eq("application_id", application.id)
      .eq("status", "success")
      .maybeSingle();

    if (existingPaymentError) {
      return respond({ error: "Could not check payment status." }, 500);
    }

    if (existingPayment) {
      return respond({ error: "This application has already been paid." }, 409);
    }

    const reference = crypto.randomUUID();

    const { data: payment, error: insertError } = await admin
      .from("payments")
      .insert({
        application_id: application.id,
        user_id: user.id,
        amount,
        reference,
        status: "initialized",
      })
      .select("id")
      .single();

    if (insertError || !payment) {
      console.error("Payment record creation failed:", insertError);
      return respond({ error: "Could not create payment record." }, 500);
    }

    const paystackResponse = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackSecret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: user.email,
          amount: Math.round(amount * 100),
          currency: "GHS",
          reference,
          metadata: {
            application_id: application.id,
            user_id: user.id,
          },
          ...(callbackUrl ? { callback_url: callbackUrl } : {}),
        }),
      }
    );

    const result = await paystackResponse.json();

    if (
      !paystackResponse.ok ||
      !result.status ||
      !result.data?.authorization_url ||
      result.data.reference !== reference
    ) {
      await admin
        .from("payments")
        .update({ status: "failed" })
        .eq("id", payment.id);

      return respond({
        error: result.message || "Could not initialize Paystack payment.",
      }, 502);
    }

    return respond({
      success: true,
      authorization_url: result.data.authorization_url,
      reference,
    });

  } catch (error) {
    console.error("Payment initialization error:", error);
    return respond({ error: "An unexpected payment error occurred." }, 500);
  }
});
