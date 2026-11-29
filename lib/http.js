// Shared HTTP helper for the Tessie REST nodes (command, query, energy-command, energy-query).

const TIMEOUT_MS = 30000;

// Build "a=1&b=2" from [key, value] pairs, URL-encoding values and skipping undefined.
function buildQuery(pairs) {
    return pairs
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("&");
}

function withQuery(url, pairs) {
    const qs = buildQuery(pairs);
    return qs ? `${url}?${qs}` : url;
}

// Call the API and send msg once. Never copies the Authorization header onto msg.
//   options: { method, url, token, body?, binary?, transform? }
//   transform: optional function applied to the parsed JSON body before it is put in msg.payload.
//   binary: if true and the response is image/png, msg.response gets a Buffer (used by the map query).
async function sendApiCall(node, msg, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const headers = { Authorization: "Bearer " + options.token };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    msg.api_call = { method: options.method, url: options.url };
    if (options.body !== undefined) msg.api_call.body = options.body;

    node.status({ fill: "blue", shape: "dot", text: "calling API..." });
    try {
        const response = await fetch(options.url, {
            method: options.method,
            headers,
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
            signal: controller.signal
        });
        const contentType = response.headers.get("content-type") || "";

        let data;
        if (options.binary) {
            if (contentType.includes("image/png")) {
                data = Buffer.from(await response.arrayBuffer());
            } else {
                data = await response.text();
            }
            msg.response = data;
        } else {
            const text = await response.text();
            try {
                data = text ? JSON.parse(text) : {};
            } catch (parseError) {
                data = text;
            }
            if (options.transform) data = options.transform(data);
            msg.payload = data;
        }

        msg.api_response = {
            ok: response.ok,
            status: response.status,
            statusText: response.statusText,
            content_type: contentType
        };

        if (!response.ok) {
            node.status({ fill: "red", shape: "ring", text: `HTTP ${response.status} at ${new Date().toLocaleTimeString()}` });
            node.error(`API call failed with HTTP ${response.status} ${response.statusText}`, msg);
        } else if (options.binary && !contentType.includes("image/png")) {
            node.status({ fill: "yellow", shape: "ring", text: "non-PNG response" });
            node.warn(`Non-PNG response received for map query: ${String(data).slice(0, 200)}`);
        } else {
            node.status({});
        }
    } catch (error) {
        msg.response = `Fetch error: ${error.name} - ${error.message}`;
        node.status({ fill: "red", shape: "ring", text: `error: ${error.message}` });
        node.error(`API call failed: ${error.message}`, msg);
    } finally {
        clearTimeout(timeout);
        node.send(msg);
    }
}

// Report a configuration problem consistently and still pass the message on.
function configError(node, msg, text) {
    msg.response = text;
    node.status({ fill: "red", shape: "ring", text });
    node.error(text, msg);
    node.send(msg);
}

module.exports = { buildQuery, withQuery, sendApiCall, configError };
