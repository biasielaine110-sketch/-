import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { emptyBillingState } from "../functions/_lib/billing-api.js";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(webDir, ".data");
const dataFile = resolve(dataDir, "billing.json");

let queue = Promise.resolve();

function readState() {
    try {
        if (!existsSync(dataFile)) return emptyBillingState();
        return JSON.parse(readFileSync(dataFile, "utf8"));
    } catch {
        return emptyBillingState();
    }
}

function writeState(state) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(dataFile, JSON.stringify(state, null, 2), "utf8");
}

export function createFileBillingStore() {
    return {
        read() {
            const run = queue.then(() => readState());
            queue = run.catch(() => {});
            return run;
        },
        write(state) {
            const run = queue.then(() => {
                writeState(state);
                return state;
            });
            queue = run.catch(() => {});
            return run;
        },
    };
}
