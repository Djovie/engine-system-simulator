// PROPOSED firmware addition (not compiled or hardware-tested).
// Header-only Power Meter command handler for EngineBLE. firmware-reference/ is untouched.
//
// Wire protocol (module 'P', meters 1..5):
//   P,<n>,C,<code>  -> ACK,P<n>,C      set scenario
//   P,<n>,Q         -> PS,<n>,<code>   read current scenario (PowerSimulator::getScenario)
//   errors          -> ERR,P,<FORMAT|METER|SCENARIO|ACTION>
// Scenario codes (index = PowerScenario enum value):
//   N NL OL OC UV OV UF OF LP PI GF
//   = NORMAL NO_LOAD OVERLOAD OVERCURRENT UNDERVOLTAGE OVERVOLTAGE
//     UNDERFREQUENCY OVERFREQUENCY LOW_POWER_FACTOR PHASE_IMBALANCE GRID_FAILURE

#ifndef POWER_BLE_H
#define POWER_BLE_H

#include <Arduino.h>
#include <string.h>
#include <stdio.h>
#include "PowerSimulator.h"

#define POWER_BLE_MAX_METERS 5

class PowerBLE {
public:
    PowerBLE() : count_(0) {
        for (uint8_t i = 0; i < POWER_BLE_MAX_METERS; i++) meters_[i] = nullptr;
    }

    // Meter number = order of registration (1..5), same convention as EngineBLE::addEngine.
    bool addMeter(PowerSimulator& meter) {
        if (count_ >= POWER_BLE_MAX_METERS) return false;
        for (uint8_t i = 0; i < count_; i++) if (meters_[i] == &meter) return false;
        meters_[count_++] = &meter;
        return true;
    }

    uint8_t count() const { return count_; }

    // tokens[0] must be "P". Fills reply (<= 20 chars) and always returns true when handled.
    bool process(char* tokens[], uint8_t tokenCount, char* reply, size_t replySize) {
        if (tokenCount < 3) return err(reply, replySize, "FORMAT");

        char* end = nullptr;
        long n = strtol(tokens[1], &end, 10);
        if (end == tokens[1] || *end != '\0' || n < 1 || n > count_) {
            return err(reply, replySize, "METER");
        }
        PowerSimulator* meter = meters_[n - 1];
        const char* action = tokens[2];

        if (strcmp(action, "C") == 0) {
            if (tokenCount != 4) return err(reply, replySize, "FORMAT");
            PowerScenario s;
            if (!parse(tokens[3], s)) return err(reply, replySize, "SCENARIO");
            meter->setScenario(s);
            snprintf(reply, replySize, "ACK,P%ld,C", n);
            return true;
        }
        if (strcmp(action, "Q") == 0) {
            if (tokenCount != 3) return err(reply, replySize, "FORMAT");
            snprintf(reply, replySize, "PS,%ld,%s", n, code(meter->getScenario()));
            return true;
        }
        return err(reply, replySize, "ACTION");
    }

private:
    PowerSimulator* meters_[POWER_BLE_MAX_METERS];
    uint8_t count_;

    // Function-local table: valid in C++11 (an inline static member would need C++17).
    static const char* const* codes() {
        static const char* const table[11] = {
            "N", "NL", "OL", "OC", "UV", "OV", "UF", "OF", "LP", "PI", "GF"
        };
        return table;
    }

    static bool err(char* reply, size_t size, const char* reason) {
        snprintf(reply, size, "ERR,P,%s", reason);
        return true;
    }

    static bool parse(const char* v, PowerScenario& out) {
        for (uint8_t i = 0; i < 11; i++) {
            if (strcmp(v, codes()[i]) == 0) { out = static_cast<PowerScenario>(i); return true; }
        }
        return false;
    }

    static const char* code(PowerScenario s) {
        uint8_t i = static_cast<uint8_t>(s);
        return i < 11 ? codes()[i] : "N";
    }
};

#endif
