const { withQuery, sendApiCall, configError } = require("./lib/http");

// How a parameter is included:
//   "name"            -> included when cfg.name is truthy
//   ["name", "def"]   -> included when cfg.name !== undefined
//   ["name", "set"]   -> included when cfg.name is not undefined / null / ""
//   "from" / "to"     -> the computed from/to timestamps (included when truthy)
const QUERIES = {
    // per-vehicle, no parameters
    location: { path: "vin" }, plate: { path: "vin" }, status: { path: "vin" }, battery: { path: "vin" },
    firmware_alerts: { path: "vin" }, consumption_since_charge: { path: "vin" }, weather: { path: "vin" },
    last_idle_state: { path: "vin" }, drivers: { path: "vin" }, invitations: { path: "vin" },
    // The editor offers "license_plate"; the endpoint is /<vin>/plate.
    license_plate: { path: "vin", endpoint: "plate" },

    state: { path: "vin", params: [["use_cache", "def"]] },
    vehicles: { path: "root", params: [["only_active", "def"]] },
    states: { path: "vin", params: ["interval", "condense", "timezone", "distance_format", "temperature_format", "format", "from", "to"] },
    battery_health: { path: "root", params: ["from", "to", "distance_format", "only_active"] },
    battery_health_measurements: { path: "vin", endpoint: "battery_health", params: ["from", "to", "distance_format"] },
    map: { path: "vin", binary: true, params: [["width", "set"], ["height", "set"], ["zoom", "set"], ["marker_size", "set"], ["style", "set"]] },
    drives: {
        path: "vin", params: ["distance_format", "temperature_format", "from", "to", "timezone",
            "origin_latitude", "origin_longitude", "origin_radius", "exclude_origin",
            "destination_latitude", "destination_longitude", "destination_radius", "exclude_destination",
            "tag", "exclude_tag", "driver_profile", "exclude_driver_profile", "format", "minimum_distance", "limit"]
    },
    path: { path: "vin", params: ["from", "to", "separate", "simplify", "details"] },
    charges: {
        path: "vin", params: ["distance_format", "format", ["superchargers_only", "set"], "origin_latitude", "origin_longitude",
            "origin_radius", "exclude_origin", "timezone", "from", "to", "minimum_energy_added", "limit"]
    },
    charging_invoices: { path: "root", params: ["timezone", "from", "to", "format"] },
    idles: {
        path: "vin", params: ["distance_format", "format", "timezone", "from", "to", "origin_latitude", "origin_longitude",
            "origin_radius", "exclude_origin", "limit"]
    },
    tire_pressure: { path: "vin", params: ["pressure_format", "from", "to"] }
};

module.exports = function (RED) {
    function TessieQuery(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        function resolveTime(cfg, msg, which) {
            const type = cfg[which + "Type"];
            if (type === "date") {
                const date = cfg[which + "_date"] || "";
                const time = cfg[which + "_time"] || "";
                if (!date || !time) return "";
                return Math.floor(new Date(date + "T" + time).getTime() / 1000);
            }
            return RED.util.evaluateNodeProperty(cfg[which], type, node, msg);
        }

        node.on('input', async function (msg) {
            // Allow config properties to be overridden by inbound msg properties
            const cfg = Object.assign({}, config);
            for (const key in msg) {
                if (Object.prototype.hasOwnProperty.call(msg, key)) cfg[key] = msg[key];
            }

            const server = RED.nodes.getNode(cfg.server);
            const vehicle = RED.nodes.getNode(cfg.vehicle);
            if (!server || !vehicle) {
                return configError(node, msg, "No server or vehicle config node configured");
            }

            const q = QUERIES[cfg.queryType];
            if (!q) {
                msg.payload = "Unknown query type";
                node.status({ fill: "yellow", shape: "ring", text: "Unknown query type" });
                node.send(msg);
                return;
            }

            const times = { from: resolveTime(cfg, msg, "from"), to: resolveTime(cfg, msg, "to") };
            const params = [];
            for (const p of q.params || []) {
                const [name, rule] = Array.isArray(p) ? p : [p, "truthy"];
                const value = (name === "from" || name === "to") ? times[name] : cfg[name];
                const include =
                    rule === "def" ? value !== undefined :
                    rule === "set" ? (value !== undefined && value !== null && value !== "") :
                    Boolean(value);
                if (include) params.push([name, value]);
            }

            const base = server.baseUrl.replace(/\/+$/, "");
            const endpoint = q.endpoint || cfg.queryType;
            const url = q.path === "vin" ? `${base}/${vehicle.vin}/${endpoint}` : `${base}/${endpoint}`;
            await sendApiCall(node, msg, { method: "GET", url: withQuery(url, params), token: server.token, binary: q.binary });
        });
    }
    RED.nodes.registerType("tessie-query", TessieQuery);
};
