import Link from "next/link";
import { notFound } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { displayTransformFor } from "@/lib/measure/image-orientation";

export default async function CaptureViewerPage({
  params,
}: {
  params: { id: string };
}) {
  const artist = await getOrCreateArtist();

  const session = await prisma.captureSession.findFirst({
    where: {
      id: params.id,
      client: {
        artistId: artist.id,
      },
    },
    include: {
      client: true,
      images: true,
      },
  });

  if (!session) {
    notFound();
  }

  return (
    <main style={{ padding: "2rem" }}>
      <p>
        <Link href={`/clients/${session.client.id}`}>← Back to Client</Link>
      </p>

      <h1>Capture Session</h1>

      <p>Client: {session.client.name}</p>
      <p>Status: {session.status}</p>
      <p>Created: {session.createdAt.toLocaleDateString()}</p>

      {session.status === "SUBMITTED" && (
        <div style={{ marginTop: "0.75rem", display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
          <Link
            href={`/measure/chord?sessionId=${session.id}`}
            style={{
              display: "inline-block",
              padding: "0.5rem 1rem",
              background: "#059669",
              color: "white",
              borderRadius: "6px",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: "0.875rem",
            }}
          >
            Measure Chord Width →
          </Link>
          <Link
            href={`/measure/transverse?sessionId=${session.id}`}
            style={{
              display: "inline-block",
              padding: "0.5rem 1rem",
              background: "#0d9488",
              color: "white",
              borderRadius: "6px",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: "0.875rem",
            }}
          >
            Measure Transverse IC →
          </Link>
          <Link
            href={`/measure/longitudinal?sessionId=${session.id}`}
            style={{
              display: "inline-block",
              padding: "0.5rem 1rem",
              background: "#0891b2",
              color: "white",
              borderRadius: "6px",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: "0.875rem",
            }}
          >
            Measure Longitudinal →
          </Link>
          <Link
            href={`/measure/wz?sessionId=${session.id}`}
            style={{
              display: "inline-block",
              padding: "0.5rem 1rem",
              background: "#2563eb",
              color: "white",
              borderRadius: "6px",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: "0.875rem",
            }}
          >
            Measure W(z) →
          </Link>
          <Link
            href={`/clients/${session.client.id}/geometry?sessionId=${session.id}`}
            style={{
              display: "inline-block",
              padding: "0.5rem 1rem",
              background: "#4c1d95",
              color: "white",
              borderRadius: "6px",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: "0.875rem",
            }}
          >
            Prepare Geometry →
          </Link>
        </div>
      )}

      <section style={{ marginTop: "2rem" }}>
        <h2>Images</h2>

        {session.images.length === 0 ? (
          <p>No images uploaded yet.</p>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: "1rem",
            }}
          >
            {session.images.map((image: any) => {

              return (
                <div
                  key={image.id}
                  style={{
                    border: "1px solid #ddd",
                    borderRadius: "8px",
                    padding: "0.75rem",
                  }}
                >
                  <img
                    src={`/api/captures/images/${image.id}`}
                    alt="Capture image"
                    loading="lazy"
                    style={{
                      width: "100%",
                      borderRadius: "6px",
                      // Shared with the measurement workspaces so review and
                      // /measure/* can never disagree about which way up a
                      // capture is. Behaviour is unchanged from the inline
                      // ternary this replaces.
                      transform: displayTransformFor(image.imageType),
                    }}
                  />

                  <p style={{ marginTop: "0.5rem" }}>
  Hand: {image.hand || "-"}
  <br />
  Finger: {image.finger || "-"}
  <br />
  Type: {image.imageType || "-"}
</p>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}