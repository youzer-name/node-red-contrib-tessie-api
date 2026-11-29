const { withQuery, sendApiCall, configError } = require("./lib/http");

// Commands sent to /<vin>/command/<name>, with the cfg properties passed as query parameters
// (in this order; wait_for_completion is always added last).
const VEHICLE_COMMANDS = {
    set_temperatures: ["temperature"],
    set_seat_heat: ["seat", "level"],
    set_seat_cool: ["seat", "level"],
    set_cabin_overheat_protection: ["on", "fan_only"],
    set_cop_temp: ["cop_temp"],
    set_bioweapon_mode: ["on"],
    set_climate_keeper_mode: ["mode"],
    set_charge_limit: ["percent"],
    set_charging_amps: ["amps"],
    schedule_software_update: ["in_seconds"],
    add_charge_schedule: ["days_of_week", "enabled", "start_enabled", "end_enabled", "one_time", ["id", "schedule_id", true],
        "start_time", "end_time", "lat", "lon"],
    remove_charge_schedule: [["id", "schedule_id"]],
    add_precondition_schedule: ["days_of_week", "enabled", "one_time", ["id", "schedule_id", true], "precondition_time", "lat", "lon"],
    remove_precondition_schedule: [["id", "schedule_id"]],
    share: ["value", "locale"],
    set_speed_limit: ["mph"],
    enable_speed_limit: ["pin"],
    disable_speed_limit: ["pin"],
    clear_speed_limit_pin: ["pin"]
};

// Commands with no parameters other than wait_for_completion.
[
    "lock", "unlock", "activate_front_trunk", "activate_rear_trunk", "open_tonneau", "close_tonneau",
    "vent_windows", "close_windows", "start_climate", "stop_climate", "start_max_defrost", "stop_max_defrost",
    "start_steering_wheel_heater", "stop_steering_wheel_heater", "start_charging", "stop_charging",
    "open_charge_port", "close_charge_port", "flash", "honk", "trigger_homelink", "remote_start",
    "vent_sunroof", "close_sunroof", "enable_sentry", "disable_sentry", "enable_valet", "disable_valet",
    "cancel_software_update", "remote_boombox", "enable_guest", "disable_guest"
].forEach(c => { VEHICLE_COMMANDS[c] = []; });

module.exports = function (RED) {

    function TessieCommand(config) {
        RED.nodes.createNode(this, config);
        const node = this;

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

            const command = cfg.command;
            let url = server.baseUrl.replace(/\/+$/, "") + "/" + vehicle.vin + "/";
            let body = {};
            const params = [];

            if (VEHICLE_COMMANDS[command]) {
                url += "command/" + command;
                body = undefined;
                for (const p of VEHICLE_COMMANDS[command]) {
                    // p is either "name" or [queryName, cfgName, optional]
                    const [qName, cName, optional] = Array.isArray(p) ? p : [p, p, false];
                    if (optional && !cfg[cName]) continue;
                    params.push([qName, cfg[cName]]);
                }
                params.push(["wait_for_completion", cfg.wait_for_completion]);
            } else if (command === "set_tag") {
                url += "drives/set_tag";
                body.drives = cfg.drives;
                body.tag = cfg.tag;
            } else if (command === "set_cost") {
                url += `charges/${encodeURIComponent(cfg.charge_id)}/set_cost`;
                body.cost = cfg.cost;
            } else if (command === "plate") {
                url += "plate";
                body.plate = cfg.plate;
            } else if (command === "wake" || command === "invitations") {
                url += command;
                body = undefined;
            } else if (command === "delete") {
                url += `drivers/${encodeURIComponent(cfg.driver_id)}/delete`;
                body.id = parseInt(cfg.user_id);
                params.push(["wait_for_completion", cfg.wait_for_completion]);
            } else if (command === "revoke") {
                url += `invitations/${encodeURIComponent(cfg.user_id)}/revoke`;
            } else {
                url += command;
            }

            const fullurl = withQuery(url, params);
            msg.fullurl = fullurl;
            msg.body = body;
            await sendApiCall(node, msg, { method: "POST", url: fullurl, token: server.token, body });
        });
    }
    RED.nodes.registerType("tessie-command", TessieCommand);
};
