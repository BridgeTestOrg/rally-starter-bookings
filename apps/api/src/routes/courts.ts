import { sortCourtsById } from "@rally/domain";
import type { FastifyInstance } from "fastify";

const courtListSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["id", "name", "city", "timeZone", "lights", "parking"],
    additionalProperties: false,
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      city: { type: "string" },
      timeZone: { type: "string" },
      lights: { type: "boolean" },
      parking: { type: "boolean" },
    },
  },
} as const;

/** `GET /courts`: the public court list from the startup catalog, ordered by id. */
export async function courtRoutes(app: FastifyInstance): Promise<void> {
  app.get("/courts", { schema: { response: { 200: courtListSchema } } }, async () =>
    sortCourtsById(app.courts).map(({ id, name, city, timeZone, lights, parking }) => ({
      id,
      name,
      city,
      timeZone,
      lights,
      parking,
    })),
  );
}
