# Proposed patch: route Power (module P) commands through EngineBLE

Status: PROPOSED. Not compiled, not hardware-tested. firmware-reference/ is untouched.
Copy `PowerBLE.h` next to EngineBLE.h, then apply the three edits below to your real EngineBLE files.

## 1. EngineBLE.h

Add the include after `#include "EngineSimulator.h"`:

```cpp
#include "PowerBLE.h"
```

Add to the public section:

```cpp
    // Register Power meters in order: first call = meter 1 ... fifth = meter 5.
    // Call before begin(). Use the same PowerSimulator objects that PowerModbus uses.
    bool addPowerMeter(PowerSimulator& meter) { return power_.addMeter(meter); }
```

Add to the private section:

```cpp
    PowerBLE power_;
```

## 2. EngineBLE.cpp, processCommand()

Insert directly BEFORE the existing `// Module validation` block (after the `tokenCount < 3` check):

```cpp
    // Power module: handled by PowerBLE, Engine path below is unchanged.
    if (strcmp(tokens[0], "P") == 0) {
        char reply[24];
        power_.process(tokens, tokenCount, reply, sizeof(reply));
        ble_.sendText(String(reply));
        return;
    }
```

Everything after this block (E module validation and all E actions) stays as it is, so existing Engine commands behave exactly as before.

## 3. Main sketch

```cpp
// after creating PowerSimulator power1..power5 and registering them with PowerModbus:
engineBLE.addPowerMeter(power1);  // meter 1
engineBLE.addPowerMeter(power2);
engineBLE.addPowerMeter(power3);
engineBLE.addPowerMeter(power4);
engineBLE.addPowerMeter(power5);  // meter 5
// then engineBLE.begin("BLE_RND-Sim");
```

Meter n here must be the same PowerSimulator that PowerModbus serves, so BLE scenarios show up in Modbus telemetry. PowerModbus is not modified.

## Wire protocol

| App sends | Reply |
|---|---|
| `P,<n>,C,<code>` | `ACK,P<n>,C` |
| `P,<n>,Q` | `PS,<n>,<code>` |
| any invalid P command | `ERR,P,<FORMAT\|METER\|SCENARIO\|ACTION>` |

Codes: N=NORMAL, NL=NO_LOAD, OL=OVERLOAD, OC=OVERCURRENT, UV=UNDERVOLTAGE, OV=OVERVOLTAGE, UF=UNDERFREQUENCY, OF=OVERFREQUENCY, LP=LOW_POWER_FACTOR, PI=PHASE_IMBALANCE, GF=GRID_FAILURE. Index = PowerScenario enum value.

An invalid code or meter number only produces ERR and never calls setScenario, so other meters are unaffected.

## Notes and risks

- Replies are on the same notify characteristic as Engine telemetry. Engine ACK is `ACK,<n>,<a>` and Power ACK is `ACK,P<n>,C`, so the app can tell them apart.
- The reply is sent from processCommand, as Engine ACKs are. Replies are at most 12 characters, under the 20-character limit.
- GRID_FAILURE only affects a meter in GRID mode, and generator-mode output needs setGeneratorInput(true, rpm, load) from the engine. That is a PowerSimulator property, not changed here.
- Unverified: BLECommunication::sendText behaviour, and how the main sketch feeds generator input.
