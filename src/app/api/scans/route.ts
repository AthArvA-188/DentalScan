import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { DEMO_CLINIC_ID, DEMO_PATIENT_ID } from "@/lib/constants";

/**
 * Scan submission endpoint.
 *
 * POST /api/scans
 *   body: { images: string[], patientId?: string, clinicId?: string }
 *   -> creates a Scan row with status="completed" and fires a notification
 *      for the receiving clinic. Returns { scan, notification }.
 *
 * GET /api/scans?id=...
 *   -> fetches a single scan (used by the result dashboard).
 */

type SubmitScanBody = {
  images?: unknown;
  patientId?: unknown;
  clinicId?: unknown;
};

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as SubmitScanBody;

    if (!Array.isArray(body.images) || body.images.length === 0) {
      return NextResponse.json(
        { error: "`images` must be a non-empty array of data URLs" },
        { status: 400 }
      );
    }

    const images = body.images.filter((i): i is string => typeof i === "string");
    if (images.length !== body.images.length) {
      return NextResponse.json(
        { error: "All entries in `images` must be strings" },
        { status: 400 }
      );
    }

    const patientId =
      typeof body.patientId === "string" && body.patientId.trim()
        ? body.patientId.trim()
        : DEMO_PATIENT_ID;
    const clinicId =
      typeof body.clinicId === "string" && body.clinicId.trim()
        ? body.clinicId.trim()
        : DEMO_CLINIC_ID;

    // Atomic: create the scan AND the clinic-facing notification in one go.
    const [scan, notification] = await prisma.$transaction(async (tx) => {
      const createdScan = await tx.scan.create({
        data: {
          patientId,
          clinicId,
          status: "completed",
          images: images.join(","),
          completedAt: new Date(),
        },
      });

      const createdNotification = await tx.notification.create({
        data: {
          userId: clinicId,
          type: "scan_completed",
          title: "New scan ready for review",
          message: `Patient ${patientId} completed a ${images.length}-angle scan.`,
          scanId: createdScan.id,
        },
      });

      return [createdScan, createdNotification];
    });

    // Return images as a labeled array so the 201 response is human-readable.
    const imageLabels = ["Front View", "Left View", "Right View", "Upper Teeth", "Lower Teeth"];
    const labeledImages = images.map((url, i) => ({
      label: imageLabels[i] ?? `Angle ${i + 1}`,
      index: i,
      dataUrl: url.slice(0, 60) + "…",  // Truncate for readability in network tab
    }));

    return NextResponse.json({
      scan: {
        ...scan,
        images: labeledImages,
        imageCount: images.length,
      },
      notification,
    }, { status: 201 });
  } catch (err) {
    console.error("[/api/scans POST] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "Missing `id` query parameter" }, { status: 400 });
  }

  try {
    const scan = await prisma.scan.findUnique({ where: { id } });
    if (!scan) {
      return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    }

    return NextResponse.json({
      ...scan,
      images: scan.images ? scan.images.split(",").filter(Boolean) : [],
    });
  } catch (err) {
    console.error("[/api/scans GET] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
