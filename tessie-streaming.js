module.exports = function (RED) {
    const WebSocket = require('ws');
    const axios = require('axios');

    function TessieStreamingNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        node.status({ fill: "gray", shape: "ring", text: "Waiting for start signal" });

        let isStarting = false;
        let isRunning = false;
        let manualStop = false;
        let streamingHealthy = false;
        let refreshHealthy = false;

        let isVehicleAsleep = false;
        let statusPollTimer = null;

        let lastStreamingMessageTime = Date.now();
        const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
        let inactivityWatchdogTimer;
        // WebSocket ping/pong keepalive. Without it a half-open connection (NAT or router drop, silent
        // server-side close) stays OPEN forever and no data or reconnect ever arrives.
        const PING_INTERVAL_MS = 30 * 1000;
        let pingTimer = null;
        let pongReceived = true;
        let reconnectAttempts = 0;
        let reconnectInProgress = false;
        let lastWakeRefreshTime = 0;
        let ws;
        let refreshTimer;
        let heartbeatTimer;

        const vehicleConfig = RED.nodes.getNode(config.vehicle);
        const serverConfig = RED.nodes.getNode(config.server);
        const streamConfig = RED.nodes.getNode(config.streamServer);

        const vehicleName = vehicleConfig.name;
        const vin = vehicleConfig.vin;
        const queryToken = serverConfig.token;
        const streamToken = streamConfig.token;
        const baseUrl = serverConfig.baseUrl.replace(/\/+$/, "");
        const streamBaseURL = streamConfig.baseUrl.replace(/\/+$/, "");

        const topicRoot = config.topicRoot || "tessie-api";
        const parsedInterval = parseInt(config.refreshInterval);
        const refreshInterval = Number.isNaN(parsedInterval) ? 300 : parsedInterval; // 0 disables the periodic refresh
        const debug = config.debug;
        const units = config.units || "metric";
        const autoStart = config.autoStart;
        const groupOutput = config.groupOutput;
        // "all": every REST refresh publishes every field. "changed": only fields whose value differs from
        // what this node last published for that topic (from the stream or an earlier refresh).
        const refreshPublish = config.refreshPublish === "changed" ? "changed" : "all";
        const lastPublished = new Map(); // topicPath -> JSON of last payload sent

        const whitelist = (config.whitelist || "").split(",").map(s => s.trim()).filter(Boolean);
        const blacklist = (config.blacklist || "").split(",").map(s => s.trim()).filter(Boolean);


        //map streaming keys to REST API keys
        // NOTE: All keys in this map must be lowercase to ensure consistent lookup and filtering.
        const chargeState = {
            batteryheateractive: "charge_state/battery_heater_on",
            batteryheateron: "charge_state/battery_heater_on",
            lifetimeenergychargedkwh: "charge_state/lifetime_energy_charged",
            nominalfullpackenergykwh: "charge_state/nominal_full_pack_energy",
            superchargersessiontripplanner: "charge_state/supercharger_session_trip_planner",
            acchargingpower: "charge_state/ac_charging_power", //key does not exist in REST API
            batterycurrent: "charge_state/battery_current",
            batterylevel: "charge_state/battery_level",
            batteryvoltage: "charge_state/battery_voltage",
            chargeamps: "charge_state/charge_amps",
            chargecurrentrequest: "charge_state/charge_current_request",
            chargecurrentrequestmax: "charge_state/charge_current_request_max",
            chargeenergyadded: "charge_state/charge_energy_added",
            chargeenablerequest: "charge_state/charge_enable_request",
            chargelimitsoc: "charge_state/charge_limit_soc",
            chargeractualcurrent: "charge_state/charger_actual_current",
            chargerphases: "charge_state/charger_phases",
            chargerpower: "charge_state/charger_power",
            chargervoltage: "charge_state/charger_voltage",
            chargeportdooropen: "charge_state/charge_port_door_open",
            chargeportlatch: "charge_state/charge_port_latch",
            chargingstate: "charge_state/charging_state",
            dcchargingpower: "charge_state/dc_charging_power", //key does not exist in REST API
            energyremaining: "charge_state/energy_remaining",
            estbatteryrange: "charge_state/est_battery_range",
            fastchargerpresent: "charge_state/fast_charger_present",
            fastchargertype: "charge_state/fast_charger_type",
            idealbatteryrange: "charge_state/ideal_battery_range",
            ischarging: "charge_state/is_charging", //key does not exist in REST API
            lifetimeenergyused: "charge_state/lifetime_energy_used",
            moduletempmax: "charge_state/module_temp_max",
            moduletempmin: "charge_state/module_temp_min",
            packcurrent: "charge_state/pack_current",
            packvoltage: "charge_state/pack_voltage",
            ratedrange: "charge_state/battery_range",
            scheduledchargingpending: "charge_state/scheduled_charging_pending",
            scheduledchargingstarttime: "charge_state/scheduled_charging_start_time",
            soc: "charge_state/battery_level",
            timetofullcharge: "charge_state/time_to_full_charge"
        };

        const driveState = {
            destinationname: "drive_state/active_route_destination",
            expectedenergypercentattriparrival: "drive_state/active_route_energy_at_arrival",
            gpsheading: "drive_state/heading",
            heading: "drive_state/heading",
            latitude: "drive_state/latitude",
            longitude: "drive_state/longitude",
            milestoarrival: "drive_state/active_route_miles_to_arrival",
            minutestoarrival: "drive_state/active_route_minutes_to_arrival",
            power: "drive_state/power",
            shiftstate: "drive_state/shift_state",
            speed: "drive_state/speed",
            vehiclespeed: "drive_state/speed"
        };

        const climateState = {
            batteryheater: "climate_state/battery_heater",
            cabinoverheatprotection: "climate_state/cabin_overheat_protection",
            climateseatcoolingfrontleft: "climate_state/seat_fan_front_left",
            climateseatcoolingfrontright: "climate_state/seat_fan_front_right",
            hvacsteeringwheelheatauto: "climate_state/auto_steering_wheel_heat",
            drivertempsetting: "climate_state/driver_temp_setting",
            fanstatus: "climate_state/fan_status",
            hvaclefttemperaturerequest: "climate_state/driver_temp_setting",
            hvacsteeringwheelheatlevel: "climate_state/steering_wheel_heat_level",
            insidetemp: "climate_state/inside_temp",
            isautoconditioningon: "climate_state/is_auto_conditioning_on",
            isclimateon: "climate_state/is_climate_on",
            isfrontdefrosteron: "climate_state/is_front_defroster_on",
            ispreconditioning: "climate_state/is_preconditioning",
            isreardefrosteron: "climate_state/is_rear_defroster_on",
            outsidetemp: "climate_state/outside_temp",
            passengertempsetting: "climate_state/passenger_temp_setting",
            seatheaterleft: "climate_state/seat_heater_left",
            seatheaterright: "climate_state/seat_heater_right",
            seatheaterrearcenter: "climate_state/seat_heater_rear_center",
            seatheaterrearleft: "climate_state/seat_heater_rear_left",
            seatheaterrearright: "climate_state/seat_heater_rear_right"
        };

        const vehicleState = {
            currentlimitmph: "vehicle_state/speed_limit_mode/current_limit_mph",
            driverseatoccupied: "vehicle_state/driver_seat_occupied",
            homelinknearby: "vehicle_state/homelink_nearby",
            isdriverpresent: "vehicle_state/is_driver_present",
            isuserpresent: "vehicle_state/is_user_present",
            isvehiclelocked: "vehicle_state/locked",
            locked: "vehicle_state/locked",
            mediaaudiovolume: "vehicle_state/media_info/audio_volume",
            mediaaudiovolumeincrement: "vehicle_state/media_info/audio_volume_increment",
            mediaaudiovolumemax: "vehicle_state/media_info/audio_volume_max",
            medianowplayingalbum: "vehicle_state/media_info/now_playing_album",
            medianowplayingartist: "vehicle_state/media_info/now_playing_artist",
            medianowplayingduration: "vehicle_state/media_info/now_playing_duration",
            medianowplayingelapsed: "vehicle_state/media_info/now_playing_elapsed",
            medianowplayingstation: "vehicle_state/media_info/now_playing_station",
            medianowplayingtitle: "vehicle_state/media_info/now_playing_title",
            mediaplaybacksource: "vehicle_state/media_info/now_playing_source",
            odometer: "vehicle_state/odometer",
            softwareupdatedownloadpercentcomplete: "vehicle_state/software_update/download_perc",
            softwareupdateinstallationpercentcomplete: "vehicle_state/software_update/install_perc",
            softwareupdatescheduledstarttime: "vehicle_state/software_update/start_time", //key does not exist in REST API
            softwareupdateversion: "vehicle_state/software_update/version",
            softwareupdateavailable: "vehicle_state/software_update/available", //key does not exist in REST API
            softwareupdateinprogress: "vehicle_state/software_update/in_progress", //key does not exist in REST API
            pintodriveenabled: "vehicle_state/pin_to_drive_enabled",
            selfdrivingmilessincereset: "vehicle_state/self_driving_miles_since_reset", //key does not exist in REST API
            tpmshardwarnings: "vehicle_state/tpms_hard_warnings", //raw value; REST has per-tire booleans
            tpmssoftwarnings: "vehicle_state/tpms_soft_warnings", //raw value; REST has per-tire booleans
            speedlimitmode: "vehicle_state/speed_limit_mode/active",
            tpmslastseenpressuretimefl: "vehicle_state/tpms_last_seen_pressure_time_fl",
            tpmslastseenpressuretimefr: "vehicle_state/tpms_last_seen_pressure_time_fr",
            tpmslastseenpressuretimerl: "vehicle_state/tpms_last_seen_pressure_time_rl",
            tpmslastseenpressuretimerr: "vehicle_state/tpms_last_seen_pressure_time_rr",
            tpmspressurefl: "vehicle_state/tpms_pressure_fl",
            tpmspressurefr: "vehicle_state/tpms_pressure_fr",
            tpmspressurefrontleft: "vehicle_state/tpms_pressure_fl",
            tpmspressurefrontright: "vehicle_state/tpms_pressure_fr",
            tpmspressurerl: "vehicle_state/tpms_pressure_rl",
            tpmspressurerearleft: "vehicle_state/tpms_pressure_rl",
            tpmspressurerr: "vehicle_state/tpms_pressure_rr",
            tpmspressurerearright: "vehicle_state/tpms_pressure_rr",
            valetmodeenabled: "vehicle_state/valet_mode",
            vehiclename: "vehicle_state/vehicle_name",
            version: "vehicle_state/car_version"
        };

        const vehicleConfigMap = {
            wheeltype: "vehicle_config/wheel_type"
        };

        const misc = {
            timestamp: "timestamp"
        };

        const streamingKeyMap = {
            ...chargeState,
            ...driveState,
            ...climateState,
            ...vehicleState,
            ...vehicleConfigMap,
            ...misc
        };

        const compoundEnumKeys = {
            detailedchargestate: {
                prop: "detailedChargeStateValue",
                prefix: "DetailedChargeState",
                topic: "charge_state/detailed_charge_state",
                // DetailedChargeState uses the same values as the REST API's charge_state/charging_state
                // (Disconnected, NoPower, Starting, Charging, Complete, Stopped). Mirror it so that topic
                // updates in real time instead of only on the periodic refresh.
                alsoTopic: "charge_state/charging_state",
                alsoSkip: ["Unknown"]
            },
            chargeportlatch: {
                prop: "chargePortLatchValue",
                prefix: "ChargePortLatch",
                topic: "charge_state/charge_port_latch"
            },
            chargingcabletype: {
                prop: "cableTypeValue",
                prefix: "CableType",
                topic: "charge_state/conn_charge_cable"
            },
            climatekeepermode: {
                prop: "climateKeeperModeValue",
                prefix: "ClimateKeeperModeState",
                topic: "climate_state/climate_keeper_mode"
            },
            cabinoverheatprotectionmode: {
                prop: "cabinOverheatProtectionModeValue",
                prefix: "CabinOverheatProtectionModeState",
                topic: "climate_state/cabin_overheat_protection_mode"
            },
            cabinoverheatprotectiontemperaturelimit: {
                prop: "cabinOverheatProtectionTemperatureLimitValue",
                prefix: "ClimateOverheatProtectionTempLimit",
                topic: "climate_state/cabin_overheat_protection_temp_limit"
            },
            defrostmode: {
                prop: "defrostModeValue",
                prefix: "DefrostModeState",
                topic: "climate_state/defrost_mode"
            },
            fastchargertype: {
                prop: "fastChargerValue",
                prefix: "FastCharger",
                topic: "charge_state/fast_charger_type"
            },
            gear: {
                prop: "shiftStateValue",
                prefix: "ShiftState",
                topic: "drive_state/shift_state"
            },
            hvacpower: {
                prop: "hvacPowerValue",
                prefix: "HvacPowerState",
                topic: "climate_state/hvac_power"
            },
            mediaplaybackstatus: {
                prop: "mediaStatusValue",
                prefix: "MediaStatus",
                topic: "vehicle_state/media_info/media_playback_status"
            },
            scheduledchargingmode: {
                prop: "scheduledChargingModeValue",
                prefix: "ScheduledChargingMode",
                topic: "charge_state/scheduled_charging_mode"
            },
            sentrymode: {
                prop: "sentryModeStateValue",
                prefix: "SentryModeState",
                topic: "vehicle_state/sentry_mode"
            }
        };


        const WINDOW_MAP = {
            fpwindow: "front_passenger",
            fdwindow: "front_driver",
            rdwindow: "rear_driver",
            rpwindow: "rear_passenger"
        };

        const nestedObjectKeys = {
            doorstate: {
                prop: "doorValue",
                baseTopic: "vehicle_state/door_state",
                subfields: true
            },
            location: {
                prop: "locationValue",
                baseTopic: "drive_state/location",
                subfields: false // special handling in websocket loop
            },
            destinationlocation: {
                prop: "locationValue",
                baseTopic: "drive_state/active_route_destination_location",
                subfields: true
            }
        };



        const api = axios.create({
            baseURL: baseUrl,
            timeout: 10000,
            headers: { Authorization: `Bearer ${queryToken}` }
        });

        function clearTimers() {
            [inactivityWatchdogTimer, refreshTimer, statusPollTimer] // don't clear heartbeat timer
                .forEach(timer => {
                    if (timer) clearInterval(timer);
                });
            inactivityWatchdogTimer = refreshTimer = statusPollTimer = null;
        }

        function isAllowed(key) {
            const exact = whitelist.some(w => key === w);
            const white = whitelist.length === 0 || whitelist.some(w => key.startsWith(w));
            const black = blacklist.some(b => key.startsWith(b));
            return exact || (white && !black);
        }

        function safeReconnect(reason = "unspecified") {
            reconnectAttempts++;
            const delay = Math.min(30000, 1000 * Math.pow(2, reconnectAttempts)); // max 30s
            if (debug) node.log(`Reconnecting WebSocket in ${delay / 1000}s due to ${reason} (attempt ${reconnectAttempts})`);
            reconnectInProgress = true;
            setTimeout(() => {
                reconnectInProgress = false;
                connectWebSocket();
            }, delay);
        }

        function updateStatus() {
            if (!isRunning) {
                node.status({ fill: "gray", shape: "ring", text: "Stopped" });
            } else if (isStarting) {
                node.status({ fill: "yellow", shape: "ring", text: "Starting..." });
            } else if (isVehicleAsleep) {
                let timeString = new Date(lastStreamingMessageTime).toLocaleString();
                node.status({ fill: "blue", shape: "ring", text: `Vehicle asleep. Last message: ${timeString}` });
            } else if (streamingHealthy && refreshHealthy) {
                node.status({ fill: "green", shape: "dot", text: `Connected. Next refresh: ${nextRefreshTime()}` });
            } else {
                const issues = [];
                if (!streamingHealthy && ws) issues.push("streaming");
                if (!refreshHealthy) issues.push("refresh");
                let fillColor, shape;

                if (issues.length === 0) {
                    fillColor = "yellow";
                    shape = "dot";
                } else if (issues.length === 1 && issues[0] === 'streaming') {
                    fillColor = "yellow";
                    shape = "ring";
                } else {
                    fillColor = "red";
                    shape = "ring";
                }

                const text = issues.length
                    ? `Error: ${issues.join(" & ")} failed. Next refresh: ${nextRefreshTime()}`
                    : `Waiting for data... Next refresh: ${nextRefreshTime()}`;
                node.status({ fill: fillColor, shape, text });
                if (debug) node.log(text);
            }
        }

        async function pollVehicleStatus() {
            try {
                const url = `${baseUrl}/${vin}/status`;
                if (debug) node.log(`Polling vehicle status from: ${url}`);
                const res = await api.get(url);
                const status = res.data?.status;
                if (debug) node.log(`Vehicle status: ${status}`);

                if (status === "awake" && isVehicleAsleep) {
                    isVehicleAsleep = false;
                    if (statusPollTimer) {
                        clearInterval(statusPollTimer);
                        statusPollTimer = null;
                    }
                    if (debug) node.log("Vehicle woke up — reconnecting WebSocket and starting refresh");
                    // A working stream delivers the wake-up burst before /status says awake. If it stayed
                    // silent, the open socket is not delivering data: drop it so 'close' reconnects.
                    if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastStreamingMessageTime > 2 * 60 * 1000) {
                        node.warn("Vehicle awake but stream silent since " + new Date(lastStreamingMessageTime).toLocaleString() + " — reconnecting WebSocket");
                        ws.terminate();
                    }
                    // Defer updateStatus() until after connectWebSocket/startPeriodicRefresh update flags
                    connectWebSocket();
                    startPeriodicRefresh();
                    // Do not call updateStatus() here to avoid transient error log
                    return;
                } else if (status === "asleep" && !isVehicleAsleep) {
                    isVehicleAsleep = true;
                    if (debug) node.log("Vehicle went to sleep — pausing refresh (WebSocket stays connected)");
                    if (refreshTimer) {
                        clearInterval(refreshTimer);
                        refreshTimer = null;
                    }
                    if (!statusPollTimer) statusPollTimer = setInterval(pollVehicleStatus, 60000);
                }
                updateStatus();
            } catch (err) {
                node.error("Error polling vehicle status: " + err.message);
                node.status({ fill: "orange", shape: "ring", text: "Status poll failed" });
            }
        }

        function flattenObject(obj, prefix = "") {
            const result = {};
            for (const key in obj) {
                if (!obj.hasOwnProperty(key)) continue;
                const value = obj[key];
                const fullKey = prefix ? `${prefix}/${key}` : key;
                if (value !== null && typeof value === "object" && !Array.isArray(value)) {
                    Object.assign(result, flattenObject(value, fullKey));
                } else {
                    result[fullKey] = value;
                }
            }
            return result;
        }

        // Only these fields are converted. Matching on substrings like "temp" or "pressure" also hit
        // enums ("High"), booleans, timestamps (tpms_last_seen_pressure_time_*) and unit names.
        const TEMPERATURE_FIELDS = /(^|\/)(inside_temp|outside_temp|driver_temp_setting|passenger_temp_setting|max_avail_temp|min_avail_temp|module_temp_min|module_temp_max)$/;
        const PRESSURE_FIELDS = /(^|\/)tpms_pressure_(fl|fr|rl|rr)$/;

        function convertUnits(key, val) {
            if (units !== "imperial" || typeof val !== "number") return val; // leave null/invalid values alone
            const normalizedKey = key.toLowerCase();
            if (PRESSURE_FIELDS.test(normalizedKey)) return val * 14.5038; // bar to PSI
            if (TEMPERATURE_FIELDS.test(normalizedKey)) return (val * 9 / 5) + 32; // C to F
            return val;
        }

        // Send one topic to output 1, honouring the whitelist/blacklist.
        function publish(topicPath, payload) {
            if (!isAllowed(topicPath)) return;
            send(topicPath, payload);
        }

        // Send without filtering, and remember the value for the "changed values only" refresh option.
        function send(topicPath, payload) {
            lastPublished.set(topicPath, JSON.stringify(payload));
            node.send([{ topic: `${topicRoot}/${vehicleName}/${topicPath}`, payload }, null]);
        }

        // For a REST refresh: true if this value should be published under the refreshPublish setting.
        function refreshWants(topicPath, payload) {
            return refreshPublish === "all" || lastPublished.get(topicPath) !== JSON.stringify(payload);
        }

        function nextRefreshTime() {
            const now = new Date();
            const next = new Date(now.getTime() + refreshInterval * 1000);
            return next.toLocaleTimeString();
        }

        function extractValue(valueObj) {
            if (!valueObj || typeof valueObj !== 'object') return undefined;
            if ('invalid' in valueObj && valueObj.invalid === true) return null;
            if ('doubleValue' in valueObj) return valueObj.doubleValue;
            if ('intValue' in valueObj) return valueObj.intValue;
            if ('longValue' in valueObj) return parseInt(valueObj.longValue);
            if ('stringValue' in valueObj) return valueObj.stringValue;
            if ('boolValue' in valueObj) return valueObj.boolValue;
            if ('booleanValue' in valueObj) return valueObj.booleanValue;
            if ('timestampValue' in valueObj) return valueObj.timestampValue;
            return undefined;
        }

        function connectWebSocket() {
            if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
                if (debug) node.log("WebSocket already open or connecting — skipping new connection.");
                return;
            }

            if (!isRunning) return;
            const url = `${streamBaseURL}/${vin}?access_token=${streamToken}`;
            ws = new WebSocket(url);
            const sock = ws;

            ws.on('open', () => {
                streamingHealthy = true;
                // isStarting is cleared by the first REST refresh, so the status doesn't briefly show "refresh failed"
                lastStreamingMessageTime = Date.now();
                reconnectAttempts = 0;
                reconnectInProgress = false;
                updateStatus();
                if (debug) node.log("WebSocket connected");
                const thisWs = sock;
                pongReceived = true;
                if (pingTimer) clearInterval(pingTimer);
                pingTimer = setInterval(() => {
                    if (thisWs !== ws || thisWs.readyState !== WebSocket.OPEN) return;
                    if (!pongReceived) {
                        node.warn("WebSocket ping not answered — connection is dead, reconnecting");
                        thisWs.terminate(); // fires 'close', which reconnects
                        return;
                    }
                    pongReceived = false;
                    try { thisWs.ping(); } catch (e) { thisWs.terminate(); }
                }, PING_INTERVAL_MS);
                if (inactivityWatchdogTimer) clearInterval(inactivityWatchdogTimer);
                inactivityWatchdogTimer = setInterval(() => {
                    if (!isRunning || !ws || ws.readyState !== WebSocket.OPEN) return;

                    const now = Date.now();
                    if (!isVehicleAsleep && now - lastStreamingMessageTime > INACTIVITY_TIMEOUT_MS) {
                        // Keep the WebSocket open: Tessie holds an idle connection to a sleeping car and
                        // delivers the wake-up burst (e.g. DetailedChargeState on unplug) immediately.
                        // Only pause the REST refresh and poll /status so it resumes on wake.
                        if (debug) node.log("Streaming inactivity detected — assuming vehicle is asleep; pausing refresh.");
                        isVehicleAsleep = true;
                        if (refreshTimer) {
                            clearInterval(refreshTimer);
                            refreshTimer = null;
                        }
                        if (!statusPollTimer) statusPollTimer = setInterval(pollVehicleStatus, 60000);
                        updateStatus();
                    }
                }, 60000); // check every minute

            });

            ws.on('pong', () => { pongReceived = true; });

            ws.on('message', (data) => {
                try {
                    const parsed = JSON.parse(data);

                    lastStreamingMessageTime = Date.now();

                    if (Array.isArray(parsed.data) && isVehicleAsleep) {
                        // Data from the stream means the car is awake: resume refresh without waiting for the /status poll.
                        isVehicleAsleep = false;
                        if (statusPollTimer) {
                            clearInterval(statusPollTimer);
                            statusPollTimer = null;
                        }
                        if (debug) node.log("Streaming data received while asleep — vehicle awake, resuming refresh");
                        const now = Date.now();
                        if (now - lastWakeRefreshTime > 60000) {
                            lastWakeRefreshTime = now;
                            startPeriodicRefresh();
                        }
                    }

                    if (Array.isArray(parsed.data)) {
                        parsed.data.forEach(item => {
                            const key = item.key.toLowerCase();

                            if (compoundEnumKeys[key]) {
                                const { prop, prefix, topic, alsoTopic, alsoSkip } = compoundEnumKeys[key];
                                const raw = item.value?.[prop];
                                if (typeof raw === "string" && raw.startsWith(prefix)) {
                                    const state = raw.slice(prefix.length);
                                    publish(topic, state);
                                    if (alsoTopic && !(alsoSkip || []).includes(state)) publish(alsoTopic, state);
                                    return;
                                }
                                if (item.value?.invalid === true) {
                                    // e.g. Gear while the car is off: clear the mapped topic instead of using unmapped/<key>
                                    publish(topic, null);
                                    return;
                                }
                            }

                            if (key in WINDOW_MAP && item.value?.windowStateValue) {
                                const state = item.value.windowStateValue.replace("WindowState", "");
                                publish(`vehicle_state/window_state/${WINDOW_MAP[key]}`, state);
                                return;
                            }

                            if (key === "location" && item.value?.locationValue) { //special handling for location topics
                                const lat = item.value.locationValue.latitude;
                                const lon = item.value.locationValue.longitude;
                                publish("drive_state/latitude", lat);
                                publish("drive_state/longitude", lon);
                                publish("drive_state/location", { latitude: lat, longitude: lon });
                                return;
                            }

                            if (nestedObjectKeys[key]) {
                                const { prop, baseTopic, subfields } = nestedObjectKeys[key];
                                const nested = item.value?.[prop];
                                if (nested && typeof nested === "object") {
                                    // Publish full object
                                    publish(baseTopic, nested);
                                    // Publish each subfield
                                    if (subfields) {
                                        Object.entries(nested).forEach(([subKey, subVal]) => {
                                            const subPath = `${baseTopic}/${subKey.toLowerCase()}`;
                                            publish(subPath, convertUnits(subPath, subVal));
                                        });
                                    }
                                    return;
                                }
                            }

                            const val = extractValue(item.value);
                            const mappedPath = streamingKeyMap[key];
                            const topicPath = mappedPath || key;
                            if (val === undefined && debug) {
                                node.log(`Streaming key ${key} had undefined value: ${JSON.stringify(item.value)}`);
                            }

                            if (val !== undefined && isAllowed(topicPath)) {
                                if (mappedPath) {
                                    send(topicPath, convertUnits(topicPath, val));
                                }

                                if (!mappedPath) {
                                    send(`unmapped/${key}`, val);
                                    if (debug) {
                                        node.log(`Unmapped streaming key: ${key} → using fallback topic`);
                                        node.send([null, { payload: `Unmapped streaming key: ${key} → using fallback topic` }]);
                                    }
                                }
                            }
                        });

                        if (Array.isArray(parsed.data) && parsed.data.length > 0) {
                            const lastKey = parsed.data[parsed.data.length - 1].key;
                            const timeStr = new Date().toLocaleString();
                            node.status({
                                fill: "green",
                                shape: "dot",
                                text: `Received ${lastKey} - ${timeStr}`
                            });
                        }

                        if (debug) node.send([null, { payload: parsed }]);
                    } else if (parsed.alerts) {
                        const msgOut = {
                            topic: `${topicRoot}/${vehicleName}/alerts`,
                            payload: JSON.stringify(parsed)
                        };
                        node.send([msgOut, null]);
                    } else if (parsed.connectionId) {
                        const msgOut = {
                            topic: `${topicRoot}/${vehicleName}/connectivity`,
                            payload: JSON.stringify(parsed)
                        };
                        node.send([msgOut, null]);
                    } else {
                        //node.warn("WebSocket message received but 'data' is not an array.");
                        if (debug) {
                            node.log("Unexpected WebSocket payload: " + JSON.stringify(parsed));
                        }
                    }
                } catch (err) {
                    node.error("Error parsing WebSocket message: " + err.message);
                }
            });

            ws.on('close', () => {
                if (sock !== ws) return; // an older socket closing after a replacement was opened
                streamingHealthy = false;
                if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
                if (inactivityWatchdogTimer) clearInterval(inactivityWatchdogTimer);
                if (manualStop) {
                    node.status({ fill: "gray", shape: "ring", text: "Stopped" });
                    manualStop = false;
                } else {
                    if (!isStarting) updateStatus();
                    // Reconnect even while asleep so the wake-up burst is not missed.
                    if (isRunning && !reconnectInProgress) {
                        if (debug) node.log("WebSocket disconnected. Reconnecting...");
                        safeReconnect("socket close");
                    }
                }
            });

            ws.on('error', (err) => {
                if (sock !== ws) return;
                streamingHealthy = false;
                if (!isStarting) updateStatus();
                node.error("WebSocket error: " + err.message);
            });
        }

        function startPeriodicRefresh() {
            if (debug) node.log("startPeriodicRefresh() called");
            if (!isRunning) return;
            if (isVehicleAsleep) {
                if (!isStarting && debug) node.log("Vehicle is asleep — do initial refresh");
                if (!isStarting) return;
            }
            if (refreshInterval === 0) {
                if (debug) node.log("Periodic refresh disabled (interval set to 0)");
                refreshHealthy = true;
                isStarting = false;
                updateStatus();
                return;
            }
            if (refreshTimer) {
                if (debug) node.log("Refresh timer already running — skipping reinit");
                return;
            }

            let timerInitialized = false;

            async function doRefresh() {
                try {
                    const url = `${baseUrl}/${vin}/state`;
                    if (debug) node.log(`Requesting vehicle state from: ${url}`);
                    const res = await api.get(url);
                    const data = res.data;

                    // Always emit payloads on first refresh, even if asleep
                    const flattened = flattenObject(data);

                    let skipped = 0;
                    if (groupOutput) {
                        // With "changed" only the changed fields are included; nothing is sent if none changed.
                        const groupedPayload = {};
                        for (const key in flattened) {
                            if (!isAllowed(key)) continue;
                            const val = convertUnits(key, flattened[key]);
                            if (refreshWants(key, val)) {
                                groupedPayload[key] = val;
                                lastPublished.set(key, JSON.stringify(val));
                            } else {
                                skipped++;
                            }
                        }
                        if (Object.keys(groupedPayload).length > 0 || refreshPublish === "all") {
                            node.send([{
                                topic: `${topicRoot}/${vehicleName}/state`,
                                payload: groupedPayload
                            }, debug ? { payload: data } : null]);
                        }
                    } else {
                        for (const key in flattened) {
                            if (!isAllowed(key)) continue;
                            const val = convertUnits(key, flattened[key]);
                            if (refreshWants(key, val)) send(key, val);
                            else skipped++;
                        }
                        if (debug) node.send([null, { payload: data }]);

                        if ("drive_state/latitude" in flattened && "drive_state/longitude" in flattened) {
                            const location = { latitude: flattened["drive_state/latitude"], longitude: flattened["drive_state/longitude"] };
                            if (refreshWants("drive_state/location", location)) send("drive_state/location", location);
                        }
                    }
                    if (debug && refreshPublish === "changed") node.log(`Refresh: ${skipped} unchanged values not published`);

                    // If vehicle is asleep, do not schedule further refreshes until it wakes up
                    if (data?.state === "asleep") {
                        if (refreshTimer) {
                            clearInterval(refreshTimer);
                            refreshTimer = null;
                        }

                        // Always update status and start polling if needed, even if already asleep.
                        // The WebSocket stays connected so the wake-up burst is received immediately.
                        if (!statusPollTimer) {
                            statusPollTimer = setInterval(pollVehicleStatus, 60000);
                            if (debug) node.log("Started status polling timer");
                        }
                        isVehicleAsleep = true;
                        isStarting = false;
                        updateStatus();
                        if (debug) node.log("Vehicle reported asleep via REST — pausing refresh");
                        return;
                    }

                    // Start the timer only after confirming vehicle is awake
                    if (!timerInitialized && !isVehicleAsleep && data?.state !== "asleep") {
                        refreshTimer = setInterval(doRefresh, refreshInterval * 1000);
                        timerInitialized = true;
                        if (debug) node.log(`Refresh timer started with interval ${refreshInterval}s`);
                    }

                    refreshHealthy = true;
                    isStarting = false;

                    const timeStr = new Date().toLocaleString();
                    node.status({
                        fill: "green",
                        shape: "dot",
                        text: `Received full refresh - ${timeStr}`
                    });

                } catch (err) {
                    refreshHealthy = false;
                    updateStatus();
                    node.error("Periodic refresh failed: " + (err?.message || err));
                    if (debug) node.log("Full error object: " + JSON.stringify(err, Object.getOwnPropertyNames(err)));
                }
            }

            doRefresh(); //run once immediately
        }


        function startHeartbeat() {
            heartbeatTimer = setInterval(() => {
                if (isRunning) {
                    node.send([{
                        topic: `${topicRoot}/${vehicleName}/heartbeat`,
                        payload: {
                            last_message: lastStreamingMessageTime
                        }
                    }, null]);
                }
            }, 60000);
        }

        node.on('input', (msg) => {
            const command = (msg.payload || "").toString().toLowerCase();
            if (command === "stop") {
                isRunning = false;
                manualStop = true;
                if (ws) ws.close();
                clearTimers();
                if (heartbeatTimer) {
                    clearInterval(heartbeatTimer);
                    heartbeatTimer = null;
                }
                updateStatus();
                if (debug) node.log("Stopping");
            }

            if (command === "start") {
                if (!isRunning) {
                    isRunning = true;
                    isStarting = true;
                    startPeriodicRefresh();
                    connectWebSocket();
                    startHeartbeat();
                    updateStatus();
                    if (debug) node.log("Starting");
                }
            }
        });

        if (autoStart) {
            isRunning = true;
            isStarting = true;
            startPeriodicRefresh();
            connectWebSocket();
            startHeartbeat();
            updateStatus();
            if (debug) node.log("Auto-start enabled: Starting");
        }

        node.on('close', () => {
            isRunning = false;
            if (ws) ws.terminate();
            clearTimers();
            if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = null;
            }
            updateStatus();
        });
    }

    RED.nodes.registerType("tessie-streaming", TessieStreamingNode);
};