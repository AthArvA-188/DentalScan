/**
 * Demo identifiers used while there is no real auth layer.
 *
 * In production these would come from the authenticated session (patient) and
 * the clinic routing layer (clinicId). Keeping them as named constants means
 * we only have one place to swap out when auth is wired up.
 */

export const DEMO_PATIENT_ID = "demo-patient";
export const DEMO_CLINIC_ID = "demo-clinic";

export const SCAN_VIEWS = [
  { key: "front", label: "Front View", instruction: "Look straight at the camera, open your mouth wide, and show your front teeth." },
  { key: "left", label: "Left View", instruction: "Turn your head to the left, open your mouth, and show the left side of your teeth." },
  { key: "right", label: "Right View", instruction: "Turn your head to the right, open your mouth, and show the right side of your teeth." },
  { key: "upper", label: "Upper Teeth", instruction: "Tilt your head back, open your mouth as wide as possible, and show your upper teeth." },
  { key: "lower", label: "Lower Teeth", instruction: "Tilt your chin down, open your mouth as wide as possible, and show your lower teeth." },
] as const;

export type ScanViewKey = (typeof SCAN_VIEWS)[number]["key"];
