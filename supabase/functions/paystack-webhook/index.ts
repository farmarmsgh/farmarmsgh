
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function respond(message: string, status = 200) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain" },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;

  let difference = 0;

  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return difference === 0;
}

serve(async (req) => {
  if (req.method !== "POST") {
    return respond("Method not allowed", 405);
  }

  try {
    const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!secret || !supabaseUrl || !serviceKey) {
      return respond("Server configuration missing", 500);
    }

    const body = await req.text();
    const signature = req.headers.get("x-paystack-signature") || "";

    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-512" },
      false,
      ["sign"]
    );

    const signed = await crypto.subtle.sign(
      "HMAC",
      cryptoKey,
      new TextEncoder().encode(body)
    );

    const expectedSignature = Array.from(
      new Uint8Array(signed)
    )
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");

    if (!constantTimeEqual(signature, expectedSignature)) {
      return respond("Invalid signature", 401);
    }

    let event;

    try {
      event = JSON.parse(body);
    } catch {
      return respond("Invalid JSON", 400);
    }

    if (event.event !== "charge.success") {
      return respond("Event ignored");
    }

    const reference = event.data?.reference;

    if (typeof reference !== "string" || !reference) {
      return respond("Missing transaction reference", 400);
    }

    const verification = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secret}`,
        },
      }
    );

    const result = await verification.json();

    if (
      !verification.ok ||
      !result.status ||
      result.data?.status !== "success" ||
      result.data?.reference !== reference
    ) {
      return respond("Payment verification failed", 400);
    }

    const db = createClient(supabaseUrl, serviceKey);

    const { data: payment, error: paymentError } = await db
      .from("payments")
      .select("id,application_id,user_id,amount,status")
      .eq("reference", reference)
      .single();

    if (paymentError || !payment) {
      console.error("Payment record not found:", paymentError);
      return respond("Payment record not found", 404);
    }

    const expectedAmount = Math.round(Number(payment.amount) * 100);

    if (
      !Number.isFinite(expectedAmount) ||
      Number(result.data.amount) !== expectedAmount ||
      result.data.currency !== "GHS"
    ) {
      return respond("Payment amount or currency mismatch", 400);
    }

    if (payment.status !== "success") {
      const { error: updatePaymentError } = await db
        .from("payments")
        .update({ status: "success" })
        .eq("id", payment.id);

      if (updatePaymentError) {
        console.error("Payment update failed:", updatePaymentError);
        return respond("Could not update payment", 500);
      }
    }

    const { data: application, error: applicationError } = await db
      .from("applications")
      .select("id,status")
      .eq("id", payment.application_id)
      .single();

    if (applicationError || !application) {
      console.error("Application lookup failed:", applicationError);
      return respond("Application record not found", 500);
    }

    // Only move a submitted application into administrator review.
    // Do not overwrite an existing admin decision.
    if (application.status === "submitted") {
      const { error: updateApplicationError } = await db
        .from("applications")
        .update({ status: "paid_pending_review" })
        .eq("id", application.id)
        .eq("status", "submitted");

      if (updateApplicationError) {
        console.error("Application update failed:", updateApplicationError);
        return respond("Payment recorded; application update failed", 500);
      }
    }

    return respond("Verified payment recorded", 200);

  } catch (error) {
    console.error("Webhook processing error:", error);
    return respond("Webhook processing error", 500);
  }
});
