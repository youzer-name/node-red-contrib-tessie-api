const { sendApiCall, configError } = require("./lib/http");

module.exports = function (RED) {

    function TessieEnergyCommand(config) {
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

            const url = server.baseUrl.replace(/\/+$/, "") + "/api/1/energy_sites/" + encodeURIComponent(site.siteId) + "/" + cfg.command;
            const body = {};
            if (cfg.command === "backup") {
                body.backup_reserve_percent = Number(cfg.percent);
            } else if (cfg.command === "grid_import_export") {
                body.customer_preferred_export_rule = cfg.customer_preferred_export_rule;
                body.disallow_charge_from_grid_with_solar_installed = cfg.disallow_charge_from_grid_with_solar_installed;
            } else if (cfg.command === "off_grid_vehicle_charging_reserve") {
                body.off_grid_vehicle_charging_reserve_percent = cfg.percent;
            } else if (cfg.command === "operation") {
                body.default_real_mode = cfg.default_real_mode;
            } else if (cfg.command === "storm_mode") {
                body.enabled = cfg.enabled;
            }
            await sendApiCall(node, msg, { method: "POST", url, token: server.token, body });
        });
    }
    RED.nodes.registerType("tessie-energy-command", TessieEnergyCommand);
};
