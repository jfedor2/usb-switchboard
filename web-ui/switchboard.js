// The board's protocol (firmware/src/protocol.h) over WebHID.

"use strict";

const Switchboard = (() => {
    const VID = 0xCAFE;
    const PID = 0xBAE2;
    const REPORT_ID = 1;
    const REPORT_SIZE = 63;
    const PROTOCOL_VERSION = 1;
    const PAYLOAD_OFFSET = 4;
    const CRC_OFFSET = 59;

    const CMD_GET_STATUS = 1;
    const CMD_CONNECT = 2;
    const CMD_POWER = 3;
    const CMD_LED = 4;
    const CMD_ALL_OFF = 5;
    const CMD_FOLLOW = 7;

    const RESULTS = {
        1: "bad CRC",
        2: "bad protocol version",
        3: "bad command",
        4: "bad argument",
        5: "port in use",
        6: "expander didn't answer",
        7: "no request",
    };

    const CH_PRESENT = 0x01;
    const CH_POWER = 0x02;
    const CH_LED = 0x04;
    const CH_FAULT = 0x08;
    const CH_FAULT_LATCHED = 0x10;
    const CH_FOLLOW = 0x20;

    const CRC_TABLE = (() => {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) {
                c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            }
            t[n] = c >>> 0;
        }
        return t;
    })();

    // the same as zlib's crc32
    function crc32(bytes) {
        let c = 0xFFFFFFFF;
        for (const b of bytes) {
            c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
        }
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    class Board {
        constructor(device) {
            this.device = device;
            this.seq = Math.floor(Math.random() * 256);
            this.queue = Promise.resolve();
        }

        static supported() {
            return "hid" in navigator;
        }

        // Asks the user to pick a board. Returns null if they didn't.
        static async choose() {
            const devices = await navigator.hid.requestDevice({
                filters: [{ vendorId: VID, productId: PID }],
            });
            if (devices.length === 0) {
                return null;
            }
            const device = devices[0];
            if (!device.opened) {
                await device.open();
            }
            return new Board(device);
        }

        async close() {
            if (this.device.opened) {
                await this.device.close();
            }
        }

        // Requests go out one at a time.
        request(command, payload = []) {
            const p = this.queue.then(() => this._request(command, payload));
            this.queue = p.catch(() => {});
            return p;
        }

        async _request(command, payload) {
            this.seq = (this.seq + 1) & 0xFF;
            const req = new Uint8Array(REPORT_SIZE);
            req[0] = PROTOCOL_VERSION;
            req[1] = command;
            req[2] = this.seq;
            req.set(payload, PAYLOAD_OFFSET);
            new DataView(req.buffer).setUint32(CRC_OFFSET, crc32(req.subarray(0, CRC_OFFSET)), true);
            await this.device.sendFeatureReport(REPORT_ID, req);

            const dv = await this.device.receiveFeatureReport(REPORT_ID);
            let resp = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
            // Chrome puts the report ID in front
            if (resp.length === REPORT_SIZE + 1) {
                resp = resp.subarray(1);
            }
            if (resp.length < REPORT_SIZE) {
                throw new Error(`short response (${resp.length} bytes)`);
            }
            const crc = new DataView(resp.buffer, resp.byteOffset).getUint32(CRC_OFFSET, true);
            if (crc !== crc32(resp.subarray(0, CRC_OFFSET))) {
                throw new Error("response has a bad CRC");
            }
            if (resp[0] !== PROTOCOL_VERSION) {
                throw new Error(`protocol version ${resp[0]}, expected ${PROTOCOL_VERSION}`);
            }
            if (resp[1] !== command || resp[2] !== this.seq) {
                throw new Error(`response to another request (command ${resp[1]}, sequence ${resp[2]})`);
            }
            if (resp[3] !== 0) {
                throw new Error(RESULTS[resp[3]] || `error ${resp[3]}`);
            }
            return resp.slice(PAYLOAD_OFFSET, CRC_OFFSET);
        }

        async status() {
            const p = await this.request(CMD_GET_STATUS, [0]);
            const dv = new DataView(p.buffer);
            const portVbus = dv.getUint16(5, true);
            const n = p[7];
            const channels = [];
            for (let i = 0; i < n; i++) {
                const f = p[9 + 2 * i];
                channels.push({
                    channel: i + 1,
                    port: p[8 + 2 * i],
                    present: !!(f & CH_PRESENT),
                    power: !!(f & CH_POWER),
                    led: !!(f & CH_LED),
                    fault: !!(f & CH_FAULT),
                    faultLatched: !!(f & CH_FAULT_LATCHED),
                    follow: !!(f & CH_FOLLOW),
                });
            }
            return {
                firmware: `${p[0]}.${p[1]}`,
                railMv: dv.getUint16(2, true),
                efuseFault: !!(p[4] & 1),
                portVbus: Array.from({ length: 16 }, (_, i) => !!((portVbus >> i) & 1)),
                channels,
            };
        }

        // port 0: disconnect
        connect(channel, port) {
            return this.request(CMD_CONNECT, [channel, port]);
        }

        // channel 0: all; ends following
        power(channel, on) {
            return this.request(CMD_POWER, [channel, on ? 1 : 0]);
        }

        // channel 0: all
        led(channel, on) {
            return this.request(CMD_LED, [channel, on ? 1 : 0]);
        }

        follow(channel, on) {
            return this.request(CMD_FOLLOW, [channel, on ? 1 : 0]);
        }

        allOff() {
            return this.request(CMD_ALL_OFF);
        }
    }

    return Board;
})();
