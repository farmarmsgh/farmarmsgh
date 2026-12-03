
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const authorization = req.headers.get("Authorization") || "";

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    {
      global: {
        headers: { Authorization: authorization }
      }
    }
  );

  const { data: { user }, error: authError } =
    await supabase.auth.getUser();

  if (authError || !user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { application_id } = await req.json();

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const { data: application, error } = await admin
    .from("applications")
    .select("id,user_id,amount,status,projects(name,terms_confirmed,minimum_amount)")
    .eq("id", application_id)
    .single();

  if (error || !application || application.user_id !== user.id) {
    return Response.json(
      { error: "Application not found" },
      { status: 404 }
    );
  }

  if (
    application.status !== "submitted" ||
    !application.projects?.terms_confirmed ||
    Number(application.amount) < Number(application.projects.minimum_amount)
  ) {
    return Response.json(
      { error: "Application is not eligible for payment" },
      { status: 400 }
    );
  }

  const reference = crypto.randomUUID();

  const response = await fetch(
    "https://api.paystack.co/transaction/initialize",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("PAYSTACK_SECRET_KEY")}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: user.email,
        amount: Math.round(Number(application.amount) * 100),
        reference,
        callback_url: Deno.env.get("PAYSTACK_CALLBACK_URL")
      })
    }
  );

  const result = await response.json();

  if (!result.status) {
    return Response.json(
      { error: result.message || "Paystack error" },
      { status: 400 }
    );
  }

  await admin.from("payments").insert({
    application_id: application.id,
    user_id: user.id,
    amount: application.amount,
    reference,
    status: "initialized"
  });

  return Response.json({
    authorization_url: result.data.authorization_url,
    reference
  });
});
