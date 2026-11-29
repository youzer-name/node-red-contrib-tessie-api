const { withQuery, sendApiCall, configError } = require("./lib/http");

// queryType -> endpoint under /api/1/energy_sites/<id>/ and fixed "kind" (if any).
// The Tesla/Tessie history endpoints are calendar_history (energy, backup) and telemetry_history (charge).
const SITE_QUERIES = {
    site_info: { endpoint: "site_info" },
    live_status: { endpoint: "live_status" },
    backup_history: { endpoint: "calendar_history", kind: "backup", period: true },
    energy_history: { endpoint: "calendar_history", kind: "energy", period: true },
    charge_history: { endpoint: "telemetry_history", kind: "charge", period: false }
};

module.exports = function (RED) {
    function TessieEnergyQuery(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        node.on('input', async function (msg) {
            // Allow config properties to be overridden by inbound msg properties
            const cfg = Object.assign({}, config);
            for (const key in msg) {
                if (Object.prototype.hasOwnProperty.call(msg, key)) cfg[key] = msg[key];
            }

            const server = RED.nodes.getNode(cfg.server);
            const site = RED.nodes.getNode(cfg.site);
            if (!server || !site || !site.siteId) {
                return configError(node, msg, "No server or energy site config node configured");
            }

            const base = server.baseUrl.replace(/\/+$/, "") + "/api/1/";
            let url;
            const params = [];

            if (cfg.queryType === "products") {
                url = base + "products";
            } else if (SITE_QUERIES[cfg.queryType]) {
                const q = SITE_QUERIES[cfg.queryType];
                url = base + "energy_sites/" + encodeURIComponent(site.siteId) + "/" + q.endpoint;
                if (q.kind) {
                    params.push(["kind", q.kind]);
                    if (cfg.start_date) params.push(["start_date", cfg.start_date]);
                    if (cfg.end_date) params.push(["end_date", cfg.end_date]);
                    if (q.period && cfg.period) params.push(["period", cfg.period]);
                    params.push(["time_zone", cfg.timezone || "UTC"]);
                }
            } else {
                msg.payload = "Unknown query type";
                node.status({ fill: "yellow", shape: "ring", text: "Unknown query type" });
                node.send(msg);
                return;
            }

            // Compatibility alias for downstream flows that expect a key named after the query type.
            const queryType = cfg.queryType;
            const transform = (data) => {
                if (SITE_QUERIES[queryType]?.kind && data && typeof data === "object"
                    && Array.isArray(data.results) && data[queryType] === undefined) {
                    data[queryType] = data.results;
                }
                return data;
            };

            await sendApiCall(node, msg, { method: "GET", url: withQuery(url, params), token: server.token, transform });
        });
    }
    RED.nodes.registerType("tessie-energy-query", TessieEnergyQuery);
};
