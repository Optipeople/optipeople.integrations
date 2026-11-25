"""Reference sender for OptiCloud's IoT Hub device channel (MQTT 3.1.1 over TLS).

What it shows (see docs/channels/iot-hub.md for the rules behind each point):
  * SAS token generation from a device primary key (or use a pre-signed token).
  * TLS with server certificate verification ON (system CA store, or OPTI_CA_FILE).
  * Publish with QoS 1 and wait for PUBACK.
  * One helper per inputType: MachineState, PartCounter, Telemetry, BatchSetting, Heartbeat.
  * A client-side rate limiter: at most 1 message per 5 s per connection. Entries are sent in the
    order they were queued (FIFO). A new entry joins the last queued message only when that message
    has the same inputType, so an order start is never overtaken by later counts.
  * UTC ISO 8601 timestamps with milliseconds and 'Z'; distinct timestamps per counter (1 s apart).
  * --dry-run prints the payloads and does not connect (no key needed).

Configuration (environment variables):
  OPTI_IOTHUB_HOST   hub host, default IotHubProdOptipeople.azure-devices.net
  OPTI_DEVICE_ID     connecting device id, e.g. OM00000 (required unless --dry-run)
  OPTI_DEVICE_KEY    device primary key (base64), used to sign short-lived SAS tokens
  OPTI_SAS_TOKEN     alternative to OPTI_DEVICE_KEY: a pre-signed SAS token from OptiPeople
  OPTI_SAS_TTL       token lifetime in seconds when signing from the key, default 3600
  OPTI_CA_FILE       optional PEM bundle with the Azure IoT Hub root CAs

Examples:
  python iot_hub_sender.py --dry-run state Runtime
  python iot_hub_sender.py state "Missing Material"
  python iot_hub_sender.py count Counter 12 --rejects 1
  python iot_hub_sender.py telemetry spindletemp 41.7 --type 2
  python iot_hub_sender.py batch 9025410002 --speed 100 --field OrderNo=9649952
  python iot_hub_sender.py heartbeat
  python iot_hub_sender.py --child-id OM00000-0 demo

Requires: paho-mqtt (1.6 or 2.x). Python 3.9+. Never commit keys or tokens.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import ssl
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import quote_plus, urlencode

DEFAULT_HOST = "IotHubProdOptipeople.azure-devices.net"
PORT = 8883
API_VERSION = "2021-04-12"
MIN_INTERVAL_S = 5.0          # OptiCloud policy: max 1 message per 5 s per device
PUBACK_TIMEOUT_S = 20.0
INPUT_TYPES = ("MachineState", "PartCounter", "Telemetry", "BatchSetting", "Heartbeat")


# --------------------------------------------------------------------------- helpers

def generate_sas_token(hub_host: str, device_id: str, device_key_b64: str, ttl_seconds: int = 3600) -> tuple[str, int]:
    """Return (token, expiry_epoch). The token is the MQTT password."""
    uri = f"{hub_host}/devices/{device_id}"
    expiry = int(time.time() + ttl_seconds)
    to_sign = f"{quote_plus(uri)}\n{expiry}".encode("utf-8")
    sig = base64.b64encode(hmac.new(base64.b64decode(device_key_b64), to_sign, hashlib.sha256).digest())
    return "SharedAccessSignature " + urlencode({"sr": uri, "sig": sig, "se": str(expiry)}), expiry


def iso_utc(dt: datetime) -> str:
    """UTC ISO 8601 with milliseconds and 'Z', e.g. 2026-11-25T08:30:00.123Z."""
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def topic_for(device_id: str) -> str:
    return f"devices/{device_id}/messages/events/$.ct=application%2Fjson&$.ce=utf-8"


def num_str(value: float | int | str) -> str:
    """Values are always sent as strings; avoid '1e-05' and trailing '.0' for integers."""
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        raise TypeError("booleans are not valid values")
    if isinstance(value, int) or float(value).is_integer():
        return str(int(value))
    return format(value, "f").rstrip("0").rstrip(".")


# --------------------------------------------------------------------------- sender

class OptiIoTHubSender:
    """Queues entries in FIFO order and publishes one message at most once per MIN_INTERVAL_S.

    Consecutive entries of the same inputType share one message; a different inputType starts a new one.
    """

    def __init__(self, host: str, device_id: str, device_key: Optional[str] = None,
                 sas_token: Optional[str] = None, sas_ttl: int = 3600, ca_file: Optional[str] = None,
                 dry_run: bool = False) -> None:
        self.host = host
        self.device_id = device_id
        self.device_key = device_key
        self.static_token = sas_token
        self.sas_ttl = sas_ttl
        self.ca_file = ca_file
        self.dry_run = dry_run
        # FIFO list of pending messages: (inputType, functions[]). Never reordered.
        self._queue: list[tuple[str, list[dict[str, Any]]]] = []
        self._last_publish = 0.0
        self._last_time: dict[tuple[str, str, str], datetime] = {}
        self._client = None
        self._token_expiry: Optional[int] = None
        self._connected = threading.Event()
        self._connect_rc: Optional[int] = None

    # ---- connection -----------------------------------------------------

    def _password(self) -> str:
        if self.device_key:
            token, self._token_expiry = generate_sas_token(self.host, self.device_id, self.device_key, self.sas_ttl)
            return token
        if self.static_token:
            self._token_expiry = None
            return self.static_token
        raise RuntimeError("Set OPTI_DEVICE_KEY or OPTI_SAS_TOKEN")

    def connect(self) -> None:
        if self.dry_run:
            return
        import paho.mqtt.client as mqtt  # imported here so --dry-run works without paho installed

        try:  # paho-mqtt 2.x
            client = mqtt.Client(callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
                                 client_id=self.device_id, protocol=mqtt.MQTTv311)
        except AttributeError:  # paho-mqtt 1.x
            client = mqtt.Client(client_id=self.device_id, protocol=mqtt.MQTTv311)

        client.username_pw_set(f"{self.host}/{self.device_id}/?api-version={API_VERSION}", self._password())
        ctx = ssl.create_default_context(cafile=self.ca_file)  # verifies the server certificate and host name
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        client.tls_set_context(ctx)

        def on_connect(_c, _u, _flags, rc, _props=None):
            self._connect_rc = int(getattr(rc, "value", rc))
            self._connected.set()

        def on_disconnect(_c, _u, *args):
            self._connected.clear()

        client.on_connect = on_connect
        client.on_disconnect = on_disconnect
        self._connected.clear()
        client.connect(self.host, PORT, keepalive=60)
        client.loop_start()
        if not self._connected.wait(30):
            client.loop_stop()
            raise TimeoutError("No CONNACK within 30 s")
        if self._connect_rc != 0:
            client.loop_stop()
            raise ConnectionError(
                f"CONNACK refused, code {self._connect_rc}: bad user name, key or expired token is "
                "CONNACK 4/5 in MQTT 3.1.1, or reason code 134/135 as reported by paho-mqtt 2.x"
            )
        self._client = client

    def close(self) -> None:
        if self._client is not None:
            self._client.disconnect()
            self._client.loop_stop()
            self._client = None

    def _renew_if_needed(self) -> None:
        if self.dry_run or self._token_expiry is None:
            return
        if self._token_expiry - time.time() < 300:  # renew 5 min before expiry by reconnecting
            self.close()
            self.connect()

    # ---- queueing -------------------------------------------------------

    def _unique_time(self, input_type: str, device_id: str, name: str, when: datetime) -> datetime:
        """Identical timestamps for the same counter/tag may be dropped as duplicates: bump by 1 s.

        1 s is the only gap proven to work (DemoMachineWebJob); smaller gaps are untested.
        Many entries for one key in a burst move later by 1 s each: keep event times in the past.
        """
        key = (input_type, device_id, name)
        last = self._last_time.get(key)
        if last is not None and when < last + timedelta(seconds=1):
            when = last + timedelta(seconds=1)
        self._last_time[key] = when
        return when

    def _add(self, input_type: str, name: str, value: str, when: Optional[datetime],
             device_id: Optional[str], **extra: Any) -> dict[str, Any]:
        dev = device_id or self.device_id
        t = self._unique_time(input_type, dev, name, when or utc_now())
        entry = {"deviceId": dev, "name": name, "value": value, "time": iso_utc(t)}
        entry.update({k: v for k, v in extra.items() if v is not None})
        if self._queue and self._queue[-1][0] == input_type:
            self._queue[-1][1].append(entry)        # same type as the last queued message: merge
        else:
            self._queue.append((input_type, [entry]))  # otherwise a new message, keeping FIFO order
        return entry

    def machine_state(self, value: str, when: Optional[datetime] = None, device_id: Optional[str] = None):
        """'Runtime', 'Downtime', or a stop-reason text (max 80 chars). Call on change only."""
        if not value:
            raise ValueError("state value must not be empty")
        return self._add("MachineState", "state", value[:80], when, device_id)

    def part_count(self, counter: str, delta: float | int, when: Optional[datetime] = None,
                   device_id: Optional[str] = None):
        """Delta since last send. Negative = rejects. Never 0."""
        if delta == 0:
            return None
        return self._add("PartCounter", counter, num_str(delta), when, device_id)

    def good_and_rejects(self, counter: str, good: int, rejects: int, when: Optional[datetime] = None,
                         device_id: Optional[str] = None) -> None:
        """Rejects are stamped 1 s before the good count so neither is dropped as a duplicate."""
        when = when or utc_now()
        if rejects:
            self.part_count(counter, -abs(rejects), when - timedelta(seconds=1), device_id)
        if good:
            self.part_count(counter, good, when, device_id)

    def telemetry(self, name: str, value: float | int | str, type_code: str = "2",
                  when: Optional[datetime] = None, device_id: Optional[str] = None):
        """name must be the lowercase identifier from the machine's telemetry configuration.
        type_code: '1' integer, '2' decimal; text code is unconfirmed ('3' per the official schema)."""
        if name != name.lower():
            raise ValueError("telemetry identifiers must be lowercase")
        return self._add("Telemetry", name, num_str(value), when, device_id, type=type_code)

    def batch_setting(self, order_no: str, expected_speed: Optional[float] = None,
                      total_amount: Optional[float] = None, custom_fields: Optional[dict[str, str]] = None,
                      when: Optional[datetime] = None, device_id: Optional[str] = None):
        """Start an order on the machine. See docs/data/orders-and-batches.md."""
        order_no = (order_no or "").strip()
        if not order_no:
            raise ValueError("order number must not be empty")
        fields = [{"n": k, "v": str(v)} for k, v in (custom_fields or {}).items()] or None
        return self._add("BatchSetting", order_no, "startBatch", when, device_id,
                         e=None if expected_speed is None else num_str(expected_speed),
                         totalAmountToProduce=None if total_amount is None else num_str(total_amount),
                         customFields=fields)

    def heartbeat(self, when: Optional[datetime] = None, device_id: Optional[str] = None):
        """Send at startup and every 10 minutes."""
        return self._add("Heartbeat", "", "0", when, device_id)

    # ---- publishing -----------------------------------------------------

    def pending(self) -> int:
        return sum(len(functions) for _, functions in self._queue)

    def pump(self) -> bool:
        """Publish the oldest queued message if the rate limit allows. Returns True if sent."""
        if not self._queue:
            return False
        wait = self._last_publish + MIN_INTERVAL_S - time.monotonic()
        if wait > 0 and not self.dry_run:
            return False
        input_type, functions = self._queue[0]
        envelope = {"time": iso_utc(utc_now()), "inputType": input_type, "functions": functions}
        self._publish(envelope)          # raises on failure; the message stays first in the queue for retry
        self._queue.pop(0)
        self._last_publish = time.monotonic()
        return True

    def flush(self) -> None:
        """Send everything queued in FIFO order, one message per queued group, spaced by the rate limit."""
        while self._queue:
            if not self.pump():
                time.sleep(0.2)

    def _publish(self, envelope: dict[str, Any]) -> None:
        payload = json.dumps(envelope, separators=(",", ":"), ensure_ascii=False)
        if self.dry_run:
            print(f"[dry-run] topic: {topic_for(self.device_id or '<DEVICE_ID>')}")
            print(json.dumps(envelope, indent=2, ensure_ascii=False))
            return
        self._renew_if_needed()
        if self._client is None:
            raise RuntimeError("not connected")
        info = self._client.publish(topic_for(self.device_id), payload.encode("utf-8"), qos=1, retain=False)
        deadline = time.monotonic() + PUBACK_TIMEOUT_S
        while not info.is_published():           # is_published() turns True on PUBACK for QoS 1
            if time.monotonic() > deadline:
                raise TimeoutError("No PUBACK within 20 s; reconnect and resend the same message")
            time.sleep(0.05)
        print(f"PUBACK {envelope['inputType']} x{len(envelope['functions'])} ({len(payload)} bytes)")


# --------------------------------------------------------------------------- CLI

def main(argv: Optional[list[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Send test data to OptiCloud via Azure IoT Hub (MQTT).")
    p.add_argument("--dry-run", action="store_true", help="print payloads, do not connect")
    p.add_argument("--child-id", help="device id to put in functions[].deviceId (proxy child, e.g. OM00000-0)")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("state", help="MachineState: Runtime, Downtime or a stop reason")
    s.add_argument("value")
    c = sub.add_parser("count", help="PartCounter delta")
    c.add_argument("counter")
    c.add_argument("good", type=float)
    c.add_argument("--rejects", type=int, default=0)
    t = sub.add_parser("telemetry", help="Telemetry value")
    t.add_argument("name")
    t.add_argument("value")
    t.add_argument("--type", default="2", choices=["0", "1", "2", "3"])
    b = sub.add_parser("batch", help="BatchSetting: start an order")
    b.add_argument("order")
    b.add_argument("--speed", type=float, help="expected speed, units per hour")
    b.add_argument("--total", type=float,
                   help="totalAmountToProduce (order quantity). Gateways send it (OptiGateV2 sends \"0\"); "
                        "whether OptiCloud stores it is unconfirmed (open question O5)")
    b.add_argument("--field", action="append", default=[], help="custom field NAME=VALUE (repeatable)")
    sub.add_parser("heartbeat", help="Heartbeat")
    sub.add_parser("demo", help="heartbeat, order start, Runtime, counts, telemetry (rate-limited)")
    args = p.parse_args(argv)

    device_id = os.environ.get("OPTI_DEVICE_ID") or ("<DEVICE_ID>" if args.dry_run else "")
    if not device_id:
        p.error("set OPTI_DEVICE_ID")
    sender = OptiIoTHubSender(
        host=os.environ.get("OPTI_IOTHUB_HOST", DEFAULT_HOST),
        device_id=device_id,
        device_key=os.environ.get("OPTI_DEVICE_KEY"),
        sas_token=os.environ.get("OPTI_SAS_TOKEN"),
        sas_ttl=int(os.environ.get("OPTI_SAS_TTL", "3600")),
        ca_file=os.environ.get("OPTI_CA_FILE"),
        dry_run=args.dry_run,
    )
    dev = args.child_id

    if args.cmd == "state":
        sender.machine_state(args.value, device_id=dev)
    elif args.cmd == "count":
        good = args.good
        if good.is_integer():
            sender.good_and_rejects(args.counter, int(good), args.rejects, device_id=dev)
        else:
            if args.rejects:
                sender.part_count(args.counter, -abs(args.rejects), utc_now() - timedelta(seconds=1), dev)
            sender.part_count(args.counter, good, device_id=dev)
    elif args.cmd == "telemetry":
        sender.telemetry(args.name, args.value, args.type, device_id=dev)
    elif args.cmd == "batch":
        fields = dict(f.split("=", 1) for f in args.field)
        sender.batch_setting(args.order, args.speed, args.total, fields, device_id=dev)
    elif args.cmd == "heartbeat":
        sender.heartbeat(device_id=dev)
    elif args.cmd == "demo":
        now = utc_now() - timedelta(seconds=60)   # event times must never be in the future
        sender.heartbeat(now, dev)
        sender.batch_setting("DEMO-ORDER-1", expected_speed=120, when=now, device_id=dev)
        sender.machine_state("Runtime", now + timedelta(milliseconds=10), dev)
        sender.good_and_rejects("Counter", 12, 1, now + timedelta(seconds=30), dev)
        sender.part_count("Meter", 1.274, now + timedelta(seconds=30), dev)       # merged into the same message
        sender.telemetry("spindletemp", 41.7, "2", now, dev)
        sender.telemetry("motorload", 63, "1", now, dev)                          # merged into the same message

    try:
        sender.connect()
        sender.flush()
    finally:
        sender.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
