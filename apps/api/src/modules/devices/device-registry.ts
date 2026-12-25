import type { DeviceRegistry } from "./device-registry.contract";
import { DEVICE_REGISTRY_CONTRACT_VERSION } from "./device-registry.contract";

/**
 * The registry shipped with the product. Every entry here is SIMULATED: names are synthetic ("Simulated ..."), no vendor is named and no
 * hardware report exists. A real device is added by a human with a dated report (`hardware_tested`) in its own reviewed change.
 */
export const DEVICE_REGISTRY: DeviceRegistry = {
  contractVersion: DEVICE_REGISTRY_CONTRACT_VERSION,
  entries: [
    {
      id: "sim-printer-usb-80", deviceClass: "receipt_printer", adapter: "sim-escpos-printer", transport: "paired_bridge", paperWidthsMm: [58, 80],
      os: { name: "windows", versions: { min: "10.0", max: "11.99" } }, model: { vendor: "Simulated", name: "Thermal Printer S80" },
      driver: { name: "sim-escpos-driver", versions: { min: "1.0", max: "1.99" } }, sdk: { name: "none", versions: null }, firmware: { min: "2.0", max: "2.99" },
      evidence: { level: "simulated" },
    },
    {
      id: "sim-printer-os-dialog", deviceClass: "receipt_printer", adapter: "sim-os-print", transport: "os_print_dialog", paperWidthsMm: [80],
      os: { name: "android", versions: { min: "10", max: "16" } }, model: { vendor: "Simulated", name: "Any OS-Listed Printer" },
      driver: { name: "os-print-service", versions: { min: "1.0" } }, sdk: { name: "none", versions: null }, firmware: { min: "0" },
      evidence: { level: "simulated" },
    },
    {
      id: "sim-scanner-hid", deviceClass: "barcode_scanner", adapter: "sim-hid-scanner", transport: "web_usb",
      os: { name: "windows", versions: { min: "10.0" } }, model: { vendor: "Simulated", name: "HID Scanner H1" },
      driver: { name: "os-hid", versions: { min: "1.0" } }, sdk: { name: "none", versions: null }, firmware: { min: "1.0", max: "1.99" },
      evidence: { level: "simulated" },
    },
    {
      id: "sim-drawer-printer-kick", deviceClass: "cash_drawer", adapter: "sim-cash-drawer", transport: "paired_bridge",
      os: { name: "windows", versions: { min: "10.0" } }, model: { vendor: "Simulated", name: "Printer-Driven Drawer D1" },
      driver: { name: "sim-escpos-driver", versions: { min: "1.0", max: "1.99" } }, sdk: { name: "none", versions: null }, firmware: { min: "1.0" },
      evidence: { level: "simulated" },
    },
    {
      id: "sim-terminal-t1", deviceClass: "card_terminal", adapter: "sim-card-terminal", transport: "network",
      os: { name: "android", versions: { min: "10", max: "16" } }, model: { vendor: "Simulated", name: "Card Terminal T1" },
      driver: { name: "sim-terminal-link", versions: { min: "3.0", max: "3.99" } }, sdk: { name: "sim-terminal-sdk", versions: { min: "3.1", max: "3.99" } }, firmware: { min: "5.0", max: "5.99" },
      evidence: { level: "simulated" },
    },
  ],
};
