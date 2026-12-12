# EngineBLE Protocol (verified from firmware-reference/EngineBLE.cpp and EngineBLE.h)

## BLE identifiers
- Device name (default in `EngineBLE::begin`): `BLE_RND-Sim`
- Service UUID: `7b2e0001-6f5a-4c8d-9a21-123456789001` (confirmed by user from firmware)
- Telemetry characteristic: `7b2e0002-6f5a-4c8d-9a21-123456789001` (notify)
- Command characteristic: `7b2e0003-6f5a-4c8d-9a21-123456789001` (write)
- Note: the UUIDs are defined in `BLECommunication`, which is not in the reference folder. They are taken from the user's confirmation.

## Limits
- Max engines: 5 (`ENGINE_BLE_MAX_ENGINES`)
- Command buffer: 96 bytes including terminator, so at most 95 characters (`ENGINE_BLE_COMMAND_SIZE`)
- Command queue depth: 8. A full queue drops the command silently, with no ERR sent.
- Telemetry packets must be 20 characters or fewer (the firmware refuses to send longer ones).

## Commands (app to ESP32), comma separated, no terminator
| Action | Syntax | Notes |
|---|---|---|
| Start | `E,<n>,S` | exactly 3 tokens |
| Stop | `E,<n>,X` | exactly 3 tokens |
| Load | `E,<n>,L,<0-100>` | float, 0 to 100 |
| Scenario | `E,<n>,C,<code>` | N, OT, OP, FP, OB, LB |
| Manual override | `E,<n>,M,<param>,<value>` | rejected with ERR,MANUAL if the simulator refuses |
| Clear one override | `E,<n>,R,<param>` | |
| Clear all overrides | `E,<n>,Z` | |

`<n>` is 1 to engineCount. The long forms such as `START`, `LOAD` and `SCENARIO` are NOT supported.

Scenario codes: N = Normal, OT = Over Temperature, OP = Low Oil Pressure, FP = Low Fuel Pressure, OB = Over Boost, LB = Low Battery.

Parameter codes: RPM = engine speed, BP = boost pressure, OP = oil pressure, FP = fuel pressure, CT = coolant temperature, OT = oil temperature, BV = battery voltage, FR = fuel rate.

## Responses (ESP32 to app, on the telemetry characteristic)
- `ACK,<n>,<action>`, where action is S, X, L, C, M, R or Z.
- `ERR,<code>`: FORMAT, MODULE, ENGINE, VALUE, SCENARIO, PARAMETER, MANUAL, ACTION. ERR carries NO engine number, so the app sends one command at a time and attributes an ERR to the command in flight.

## Telemetry (ESP32 to app)
One packet is sent every 100 ms, cycling five groups per engine, then the next engine. A full refresh of one engine takes about 500 ms, and all five engines about 2.5 s. Telemetry pauses while commands are being processed.

| Type | Format |
|---|---|
| E | `E,<n>,<sourceAddress>,<state>,<rpm>,<load>` |
| P | `P,<n>,<boost>,<oilPressure>,<fuelPressure>` |
| T | `T,<n>,<coolantTemp>,<oilTemp>,<batteryVoltage>` |
| F | `F,<n>,<fuelRate>,<totalFuelUsed>` |
| H | `H,<n>,<engineHours>` |

The firmware does not report which manual overrides are active, so the app can only show the overrides it has sent itself in the current session.

## Not supported by the firmware (so not in the app)
- No command to read the current scenario or the active overrides.
- No Fuel Calculator or Power Meter interface.
- No explicit load override through M. Load uses the L command.
- No ERR code for a dropped command (full queue), so the app relies on its own timeout.

## Unverified (needs EngineSimulator.h, not in the reference folder)
- Numeric values of the engine state in the E packet. The app assumes 0=OFF, 1=CRANKING, 2=RUNNING, 3=STOPPING.
- Units of the pressure and fuel values (the app labels them kPa and L/h).
- Valid min and max for each manual override. The app uses provisional limits and the ESP32 gives the final answer.
