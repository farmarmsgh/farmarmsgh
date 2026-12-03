
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");

  if (!secret) {
    return new Response("Payment configuration missing", {
      status: 500
    });
  }

  // Read the original webhook body.
  const body = await req.text();
  const signature = req.headers.get("x-paystack-signature") || "";

  // Verify Paystack's HMAC SHA-512 signature.
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    {
      name: "HMAC",
      hash: "SHA-512"
    },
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
  ).map(byte => byte.toString(16).padStart(2, "0")).join("");

  if (signature !== expectedSignature) {
    return new Response("Invalid signature", { status: 401 });
  }

  let event;

  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  // Only process successful charge events.
  if (event.event !== "charge.success") {
    return new Response("Event ignored");
  }

  const reference = event.data?.reference;

  if (!reference) {
    return new Response("Missing transaction reference", {
      status: 400
    });
  }

  // Independently verify the transaction with Paystack.
  const verification = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secret}`
      }
    }
  );

  const result = await verification.json();

  if (
    !verification.ok ||
    !result.status ||
    result.data?.status !== "success"
  ) {
    return new Response("Payment verification failed", {
      status: 400
    });
  }

  // Connect using the server-side service role key.
  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // Find the original payment record.
  const { data: payment, error: paymentError } = await db
    .from("payments")
    .select("id, application_id, amount, status")
    .eq("reference", reference)
    .single();

  if (paymentError || !payment) {
    return new Response("Payment record not found", {
      status: 404
    });
  }

  // Check that the verified amount and currency match.
  const expectedAmount = Math.round(Number(payment.amount) * 100);

  if (
    Number(result.data.amount) !== expectedAmount ||
    result.data.currency !== "GHS"
  ) {
    return new Response("Payment amount or currency mismatch", {
      status: 400
    });
  }

  // Avoid processing the same successful payment twice.
  if (payment.status === "success") {
    return new Response("Payment already processed");
  }

  // Record the verified payment.
  const { error: updatePaymentError } = await db
    .from("payments")
    .update({ status: "success" })
    .eq("id", payment.id);

  if (updatePaymentError) {
    return new Response("Could not update payment", {
      status: 500
    });
  }

  // Move the application into administrator review.
  const { error: updateApplicationError } = await db
    .from("applications")
    .update({ status: "paid_pending_review" })
    .eq("id", payment.application_id);

  if (updateApplicationError) {
    return new Response("Payment recorded; application update failed", {
      status: 500
    });
  }

  return new Response("Verified payment recorded", {
    status: 200
  });
});
