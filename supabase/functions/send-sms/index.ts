
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function respond(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return respond({ error: "Method not allowed." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const smsProviderUrl = Deno.env.get("SMS_PROVIDER_URL");
    const smsApiKey = Deno.env.get("SMS_API_KEY");
    const senderId = Deno.env.get("SMS_SENDER_ID");

    if (!supabaseUrl || !serviceRoleKey) {
      return respond({ error: "Server configuration is incomplete." }, 500);
    }

    if (!smsProviderUrl || !smsApiKey || !senderId) {
      return respond({
        error: "SMS service is not connected yet. Configure an approved SMS provider first.",
      }, 503);
    }

    const authorization = req.headers.get("Authorization");

    if (!authorization) {
      return respond({ error: "Authentication required." }, 401);
    }

    const { createClient } = await import(
      "https://esm.sh/@supabase/supabase-js@2"
    );

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const token = authorization.replace(/^Bearer\s+/i, "");

    const { data: authData, error: authError } =
      await supabase.auth.getUser(token);

    if (authError || !authData.user) {
      return respond({ error: "Invalid user session." }, 401);
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", authData.user.id)
      .single();

    if (profileError || profile?.role !== "admin") {
      return respond({ error: "Admin permission required." }, 403);
    }

    const body = await req.json();

    const phone =
      typeof body.phone === "string" ? body.phone.trim() : "";

    const message =
      typeof body.message === "string" ? body.message.trim() : "";

    if (!/^\+?[0-9]{10,15}$/.test(phone)) {
      return respond({ error: "Enter a valid phone number." }, 400);
    }

    if (!message || message.length > 500) {
      return respond({
        error: "Message must contain 1 to 500 characters.",
      }, 400);
    }

    const smsResponse = await fetch(smsProviderUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${smsApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: phone,
        from: senderId,
        message,
      }),
    });

    if (!smsResponse.ok) {
      console.error("SMS provider rejected request:", smsResponse.status);
      return respond({ error: "SMS provider could not send the message." }, 502);
    }

    return respond({
      success: true,
      message: "SMS accepted by the provider.",
    });
  } catch (error) {
    console.error("SMS function error:", error);
    return respond({ error: "Unable to process SMS request." }, 500);
  }
});
