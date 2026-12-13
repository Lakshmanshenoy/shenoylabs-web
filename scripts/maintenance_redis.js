// Minimal Upstash REST client for the scheduled maintenance scripts.
export function redisClient(env) {
  const url = env.KV_REST_API_URL?.trim();
  const token = env.KV_REST_API_TOKEN?.trim();
  if (!url || !token) throw new Error("Missing Redis REST URL or token.");
  let base;
  try {
    base = new URL(url);
    if (base.protocol !== "https:" || base.username || base.password ||
        base.pathname !== "/" || base.search || base.hash) throw new Error();
  } catch {
    throw new Error("Invalid Redis REST URL.");
  }

  async function post(path, body) {
    let response;
    try {
      response = await fetch(new URL(path, base), {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error("Redis REST request failed.");
    }
    if (!response.ok) throw new Error("Redis REST HTTP " + response.status + ".");
    try {
      return await response.json();
    } catch {
      throw new Error("Invalid Redis REST response.");
    }
  }

  function result(reply) {
    if (!reply || "error" in Object(reply) || !Object.hasOwn(reply, "result")) {
      throw new Error("Redis command failed.");
    }
    return reply.result;
  }

  return {
    async command(args) {
      return result(await post("/", args));
    },
    async pipeline(commands) {
      const replies = await post("/pipeline", commands);
      if (!Array.isArray(replies) || replies.length !== commands.length) {
        throw new Error("Invalid Redis pipeline response.");
      }
      return replies.map(result);
    },
  };
}

export function positiveInteger(value, label) {
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error(label + " must be a positive integer.");
  }
  return Number(value);
}

export function countResult(result, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(result) || result < 0 || result > maximum) {
    throw new Error("Invalid Redis count.");
  }
  return result;
}
