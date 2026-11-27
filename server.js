const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 4173;
const SITE_ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(__dirname, "data", "bookings.json");
const MAX_BODY_BYTES = 32 * 1024;

const eventDetails = {
  date: "2026-12-18",
  venue: "The Loom",
  city: "Accra",
  startTime: "19:30",
  endTime: "22:00",
  performance: "The Quartet",
};

const invoiceDetails = {
  currency: "GHC",
  items: [
    { description: "Musician fees — 4 performers", amount: 3400 },
    { description: "Rehearsal — 2 hours per musician", amount: 1200 },
    { description: "Sound — PA, microphones & engineer allowance", amount: 3000 },
    { description: "Setup — load-in, stage setup & pack-down", amount: 950 },
  ],
  subtotal: 8550,
  total: 8550,
  depositPercent: 50,
  depositDue: 4275,
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body is too large"), { statusCode: 413 }));
        request.destroy();
        return;
      }
      body += chunk;
    });

    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });

    request.on("error", reject);
  });
}

async function readBookings() {
  await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
  try {
    return JSON.parse(await fsp.readFile(DATA_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeBookings(bookings) {
  await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
  const temporaryFile = `${DATA_FILE}.tmp`;
  await fsp.writeFile(temporaryFile, `${JSON.stringify(bookings, null, 2)}\n`, "utf8");
  await fsp.rename(temporaryFile, DATA_FILE);
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, maxLength);
}

function validateBooking(body) {
  const booking = {
    name: cleanText(body.name, 100),
    email: cleanText(body.email, 160).toLowerCase(),
    phone: cleanText(body.phone, 40),
    eventDate: cleanText(body.eventDate, 10),
    venue: cleanText(body.venue, 160),
    guestCount: cleanText(body.guestCount, 20),
    message: cleanText(body.message, 2000),
  };

  if (!booking.name) throw Object.assign(new Error("Name is required"), { statusCode: 400 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(booking.email)) {
    throw Object.assign(new Error("A valid email address is required"), { statusCode: 400 });
  }
  if (!booking.eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(booking.eventDate)) {
    throw Object.assign(new Error("A valid event date is required"), { statusCode: 400 });
  }

  const eventDate = new Date(`${booking.eventDate}T00:00:00Z`);
  if (Number.isNaN(eventDate.getTime()) || eventDate.toISOString().slice(0, 10) !== booking.eventDate) {
    throw Object.assign(new Error("A valid event date is required"), { statusCode: 400 });
  }

  if (!booking.venue) throw Object.assign(new Error("Venue is required"), { statusCode: 400 });
  return booking;
}

async function serveStatic(request, response, pathname) {
  const decodedPath = decodeURIComponent(pathname);
  let relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  let filePath = path.resolve(SITE_ROOT, relativePath);

  if (filePath !== SITE_ROOT && !filePath.startsWith(`${SITE_ROOT}${path.sep}`)) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }

  try {
    const stats = await fsp.stat(filePath);
    if (stats.isDirectory()) filePath = path.join(filePath, "index.html");

    const content = await fsp.readFile(filePath);
    response.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      sendJson(response, 404, { error: "Not found" });
      return;
    }
    throw error;
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const { pathname } = url;

    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, { status: "ok" });
      return;
    }

    if (request.method === "GET" && pathname === "/api/event") {
      sendJson(response, 200, eventDetails);
      return;
    }

    if (request.method === "GET" && pathname === "/api/invoice") {
      sendJson(response, 200, invoiceDetails);
      return;
    }

    if (request.method === "POST" && pathname === "/api/bookings") {
      const body = await readJsonBody(request);
      const booking = validateBooking(body);
      const bookings = await readBookings();
      const record = {
        id: `booking-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        status: "new",
        createdAt: new Date().toISOString(),
        ...booking,
      };
      bookings.push(record);
      await writeBookings(bookings);
      sendJson(response, 201, {
        id: record.id,
        status: record.status,
        message: "Thank you. Your booking enquiry has been received.",
      });
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { error: "Method not allowed" });
      return;
    }

    await serveStatic(request, response, pathname);
  } catch (error) {
    if (!response.headersSent) {
      sendJson(response, error.statusCode || 500, {
        error: error.statusCode ? error.message : "Internal server error",
      });
    } else {
      response.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Susan Augustt website running at http://${HOST}:${PORT}`);
});
