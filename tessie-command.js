module.exports = function(RED) {

    function TessieCommand(config) {
        RED.nodes.createNode(this,config);
        var node = this;
        node.on('input', async function(msg) {

            // Allow config properties to be overridden by inbound msg properties
            let cfg = Object.assign({}, config);
            for (const key in msg) {
                if (msg.hasOwnProperty(key)) {
                    cfg[key] = msg[key];
                }
            }

            this.server = RED.nodes.getNode(cfg.server);
            this.vehicle = RED.nodes.getNode(cfg.vehicle);
            if (this.server && this.vehicle) {
                node.status({ fill: "blue", shape: "dot", text: "calling API..." });

                const sendApiCall = async function(options) {
                        const controller = new AbortController();
                        const timeout = setTimeout(() => controller.abort(), 30000); // 30 sec timeout
                        try {
                            const response = await fetch(options.url, {
                                method: options.method,
                                headers: options.headers,
                                body: options.body ? JSON.stringify(options.body) : undefined,
                                signal: controller.signal
                            });
                            clearTimeout(timeout);
                            const data = await response.json();
                            msg.api_call = {
                                method: options.method,
                                url: options.url,
                                body: options.body,
                                headers: options.headers
                            }
                            msg.payload = data;
                        } catch (error) {
                            msg.response = `Fetch error: ${error.name} - ${error.message}`;
                            msg.api_call = {
                                method: options.method,
                                url: options.url,
                                headers: options.headers}
                            node.status({ fill: "red", shape: "ring", text: "error: " + error.message });
                            node.error(`API call failed: ${error.message}`, msg);
                            } finally {
                              clearTimeout(timeout);
                              node.send(msg);
                              node.status({});
                        }
                                            
                    };


                    var fullurl = this.server.baseUrl + '/' + this.vehicle.vin + "/";
                    var body = {};
                    var options  = {
                        method: "POST",
                           url: undefined,
                           headers: { Authorization: 'Bearer ' + this.server.token, "Content-Type": "application/json" },
                           body: {},
                           json: true
                        };
                    var params = [];
                    if (cfg.command === "set_tag") {
                        fullurl += "drives/";
                        options.body.drives = cfg.drives;
                        options.body.tag = cfg.tag;
                    } else if (cfg.command === "set_cost") {
                        fullurl += `charges/${cfg.charge_id}/`;
                        options.body.cost = cfg.cost;
                    } else if (cfg.command === "plate") {
                        options.body.plate = cfg.plate;
                    } else if (cfg.command === "wake" || cfg.command === "invitations") {
                        options.body = undefined
                    } else if (cfg.command === "set_temperatures") {
                        fullurl += "command/";
                        params.push(`temperature=${cfg.temperature}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_seat_heat" || cfg.command === "set_seat_cool") {
                        fullurl += "command/";
                        params.push(`seat=${cfg.seat}`);
                        params.push(`level=${cfg.level}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_cabin_overheat_protection") {
                        fullurl += "command/";
                        params.push(`on=${cfg.on}`);
                        params.push(`fan_only=${cfg.fan_only}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_cop_temp") {
                        fullurl += "command/";
                        params.push(`cop_temp=${cfg.cop_temp}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_bioweapon_mode") {
                        fullurl += "command/";
                        params.push(`on=${cfg.on}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_climate_keeper_mode") {
                        fullurl += "command/";
                        params.push(`mode=${cfg.mode}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "lock" || cfg.command === "unlock"
                        || cfg.command === "activate_front_trunk" || cfg.command === "activate_rear_trunk"
                        || cfg.command === "open_tonneau" || cfg.command === "close_tonneau"
                        || cfg.command === "vent_windows" || cfg.command === "close_windows"
                        || cfg.command === "start_climate" || cfg.command === "stop_climate"
                        || cfg.command === "start_max_defrost" || cfg.command === "stop_max_defrost"
                        || cfg.command === "start_steering_wheel_heater" || cfg.command === "stop_steering_wheel_heater"
                        || cfg.command === "start_charging" || cfg.command === "stop_charging"
                        || cfg.command === "open_charge_port" || cfg.command === "close_charge_port"
                        || cfg.command === "flash" || cfg.command === "honk"
                        || cfg.command === "trigger_homelink" || cfg.command === "remote_start"
                        || cfg.command === "vent_sunroof" || cfg.command === "close_sunroof"
                        || cfg.command === "enable_sentry" || cfg.command === "disable_sentry"
                        || cfg.command === "enable_valet" || cfg.command === "disable_valet"
                        || cfg.command === "cancel_software_update" || cfg.command === "remote_boombox"
                        || cfg.command === "enable_guest" || cfg.command === "disable_guest" ) {
                        options.body = undefined;
                        fullurl += "command/";
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_charge_limit") {
                        options.body = undefined;
                        fullurl += "command/";
                        params.push(`percent=${cfg.percent}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_charging_amps") {
                        fullurl += "command/";
                        params.push(`amps=${cfg.amps}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "schedule_software_update") {
                        fullurl += "command/";
                        params.push(`in_seconds=${cfg.in_seconds}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "add_charge_schedule") {
                        fullurl += "command/";
                        params.push(`days_of_week=${cfg.days_of_week}`);
                        params.push(`enabled=${cfg.enabled}`);
                        params.push(`start_enabled=${cfg.start_enabled}`);
                        params.push(`end_enabled=${cfg.end_enabled}`);
                        params.push(`one_time=${cfg.one_time}`);
                        if(cfg.schedule_id) params.push(`id=${cfg.schedule_id}`);
                        params.push(`start_time=${cfg.start_time}`);
                        params.push(`end_time=${cfg.end_time}`);
                        params.push(`lat=${cfg.lat}`);
                        params.push(`lon=${cfg.lon}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "remove_charge_schedule") {
                        fullurl += "command/";
                        params.push(`id=${cfg.schedule_id}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "add_precondition_schedule") {
                        fullurl += "command/";
                        params.push(`days_of_week=${cfg.days_of_week}`);
                        params.push(`enabled=${cfg.enabled}`);
                        params.push(`one_time=${cfg.one_time}`);
                        if(cfg.schedule_id) params.push(`id=${cfg.schedule_id}`);
                        params.push(`precondition_time=${cfg.precondition_time}`);
                        params.push(`lat=${cfg.lat}`);
                        params.push(`lon=${cfg.lon}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "remove_precondition_schedule") {
                        fullurl += "command/";
                        params.push(`id=${cfg.schedule_id}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "share") {
                        fullurl += "command/";
                        params.push(`value=${cfg.value}`);
                        params.push(`locale=${cfg.locale}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "set_speed_limit") {
                        fullurl += "command/";
                        params.push(`mph=${cfg.mph}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "enable_speed_limit" || cfg.command === "disable_speed_limit"
                        || cfg.command === "clear_speed_limit_pin") {
                        fullurl += "command/";
                        params.push(`pin=${cfg.pin}`);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "delete") {
                        fullurl += `drivers/${cfg.driver_id}/`;
                        options.body.id = parseInt(cfg.user_id);
                        params.push(`wait_for_completion=${cfg.wait_for_completion}`);
                    } else if (cfg.command === "revoke") {
                        fullurl += `invitations/${cfg.user_id}/`;
                    }    
                    
                    fullurl += cfg.command;
                    fullurl += (params.length ? ("?" + params.join("&")) : "");
                    options.url = fullurl;
                    
                    msg.fullurl = fullurl;
                    msg.headers = options.headers;
                    msg.body = options.body;
                    await sendApiCall(options)
                } else {
                    msg.server = "No config node configured or vehicle missing";
                    node.send(msg);
            }
        });
    }
    RED.nodes.registerType("tessie-command", TessieCommand);
}
