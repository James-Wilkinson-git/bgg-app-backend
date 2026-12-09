import axios from "axios";

export function createBggController({ loggedAsync }) {
  // Proxy BGG collection (xmlapi2) with server-side Bearer token — do not expose BGG_API_KEY to the client
  const getBggCollection = loggedAsync(
    "getBggCollection",
    async (req, res) => {
      try {
        if (!process.env.BGG_API_KEY) {
          return res
            .status(500)
            .json({ error: "BGG_API_KEY is not configured on the server" });
        }
        const username = req.params.username.trim();
        const q = new URLSearchParams();
        q.set("username", username);
        for (const [k, v] of Object.entries(req.query)) {
          if (k === "username") continue;
          if (Array.isArray(v)) {
            v.forEach((item) => q.append(k, String(item)));
          } else if (v != null && v !== "") {
            q.set(k, String(v));
          }
        }
        const url = `https://boardgamegeek.com/xmlapi2/collection?${q.toString()}`;
        const response = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${process.env.BGG_API_KEY}`,
          },
          responseType: "text",
          validateStatus: () => true,
        });
        const ct =
          response.headers["content-type"] || "application/xml; charset=utf-8";
        res.set("Content-Type", ct);
        res.status(response.status).send(response.data);
      } catch (error) {
        console.error("BGG collection proxy error:", error.message);
        res.status(500).json({
          error: "Failed to fetch BGG collection",
          message: error.message,
        });
      }
    },
    (req) => `username=${req.params.username}`,
  );


  // Image proxy endpoint to bypass CORS
  const proxyImage = loggedAsync("proxyImage", async (req, res) => {
    try {
      const { url } = req.query;
      if (!url) {
        return res.status(400).send("URL parameter is required");
      }

      const response = await axios.get(url, {
        responseType: "arraybuffer",
        headers: {
          "User-Agent": "Mozilla/5.0",
        },
      });

      res.set("Content-Type", response.headers["content-type"]);
      res.set("Cache-Control", "public, max-age=86400");
      res.set("Access-Control-Allow-Origin", "*");
      res.send(response.data);
    } catch (error) {
      console.error("Failed to proxy image:", error.message);
      res.status(500).send("Failed to fetch image");
    }
  });

  return { getBggCollection, proxyImage };
}
