"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import { Project } from "@/lib/types";
import { clusterIndex, discsAt, nudgeClear } from "@/lib/clusterNudge";
import {
  PIN_COLORS,
  buildPinnedPopupHTML,
  buildMultiPopupListHTML,
} from "@/lib/popupHtml";

// ISO 3166-1 alpha-3 codes for countries CfC has worked in
const CFC_COUNTRY_CODES = [
  "BOL", // Bolivia
  "KHM", // Cambodia
  "DMA", // Dominica
  "DOM", // Dominican Republic
  "GIN", // Guinea
  "GNB", // Guinea-Bissau
  "HTI", // Haiti
  "IND", // India
  "KEN", // Kenya
  "LBR", // Liberia
  "MWI", // Malawi
  "NPL", // Nepal
  "PRI", // Puerto Rico
  "RWA", // Rwanda
  "SLB", // Solomon Islands
  "ZAF", // South Africa
  "TGO", // Togo
  "VGB", // Tortola / BVI
  "USA", // USA
  "VIR", // USVI
  "UGA", // Uganda
  "ZMB", // Zambia
  "HND", // Honduras (active precon)
  "SSD", // South Sudan (active precon)
];

const COUNTRY_HIGHLIGHT = "#d4e8d0";


interface ProjectMapProps {
  projects: Project[];
}

export function ProjectMap({ projects }: ProjectMapProps) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const popupRef = useRef<mapboxgl.Popup | null>(null);
  const pinnedRef = useRef(false);
  const statsRef = useRef<HTMLDivElement>(null);
  const [mapReady, setMapReady] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "completed">("all");
  const [legendOpen, setLegendOpen] = useState(false);
  const [mapInteracted, setMapInteracted] = useState(false);

  const visibleProjects = projects.filter((p) => p.publicVisible !== false);
  const portfolioCompleted = visibleProjects.filter((p) => p.status === "completed").length;
  const portfolioActive = visibleProjects.filter((p) => p.status === "active").length;
  const mappableProjects = visibleProjects.filter((p) => p.lat != null && p.lng != null);

  const filteredProjects = mappableProjects.filter((p) => {
    const matchesStatus =
      statusFilter === "all" || p.status === statusFilter;
    const matchesSearch =
      !searchQuery ||
      p.partner.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.city && p.city.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (p.country && p.country.toLowerCase().includes(searchQuery.toLowerCase()));
    return matchesStatus && matchesSearch;
  });

  const totalProjects = mappableProjects.length;
  const completedCount = mappableProjects.filter((p) => p.status === "completed").length;
  const activeCount = mappableProjects.filter((p) => p.status === "active").length;
  const countries = new Set(mappableProjects.map((p) => p.country).filter(Boolean)).size;
  const years = visibleProjects.filter((p) => p.startYear).map((p) => p.startYear!);
  const yearRange = years.length
    ? `${Math.min(...years)}\u2013Present`
    : "";

  const buildGeoJSON = useCallback(
    (projectList: Project[]): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: projectList
        .filter((p) => p.lat && p.lng)
        .map((p, i) => ({
          type: "Feature" as const,
          geometry: {
            type: "Point" as const,
            coordinates: [p.lng!, p.lat!],
          },
          properties: {
            idx: i,
            partner: p.partner,
            city: p.city || "",
            country: p.country || "",
            type: p.type || "Other",
            details: p.details || "",
            startYear: p.startYear || 0,
            endYear: p.endYear || 0,
            status: p.status || "completed",
            website: p.website || "",
            imageUrl: p.imageUrl || "",
            // Mapbox stringifies array properties, so join here and split in the popup builder.
            imageUrls: (p.imageUrls || []).join("|"),
            imageAlts: (p.imageAlts || []).join("|"),
            imageCaptions: (p.imageCaptions || []).join("|"),
            color: p.status === "active" ? PIN_COLORS.active : PIN_COLORS.completed,
          },
        })),
    }),
    []
  );

  function createPinImage(
    color: string,
    size: number = 28
  ): { width: number; height: number; data: Uint8Array } {
    const w = size;
    const h = Math.round(size * 1.4);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;

    const cx = w / 2;
    const r = w * 0.38;
    const cy = r + 2; // center of the circle part
    const tipY = h - 1;

    // Draw pin: circle head + pointed bottom
    ctx.beginPath();
    // Start from bottom tip, curve up the left side, arc across the top, curve down the right side
    ctx.moveTo(cx, tipY);
    ctx.bezierCurveTo(cx - r * 0.3, cy + r * 1.2, cx - r, cy + r * 0.4, cx - r, cy);
    ctx.arc(cx, cy, r, Math.PI, 0, false);
    ctx.bezierCurveTo(cx + r, cy + r * 0.4, cx + r * 0.3, cy + r * 1.2, cx, tipY);
    ctx.closePath();

    // Shadow
    ctx.shadowColor = "rgba(0,0,0,0.25)";
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = color;
    ctx.fill();

    // Reset shadow for stroke
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "white";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner dot
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.38, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.95)";
    ctx.fill();

    const imageData = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: new Uint8Array(imageData.data.buffer) };
  }

  function setupCountryHighlights(mapInstance: mapboxgl.Map) {
    if (mapInstance.getSource("country-boundaries")) return;

    mapInstance.addSource("country-boundaries", {
      type: "vector",
      url: "mapbox://mapbox.country-boundaries-v1",
    });

    // Find the first symbol layer to insert below labels
    const layers = mapInstance.getStyle().layers || [];
    let insertBefore: string | undefined;
    for (const layer of layers) {
      if (layer.type === "symbol") {
        insertBefore = layer.id;
        break;
      }
    }

    mapInstance.addLayer(
      {
        id: "cfc-country-fills",
        type: "fill",
        source: "country-boundaries",
        "source-layer": "country_boundaries",
        paint: {
          "fill-color": [
            "case",
            ["in", ["get", "iso_3166_1_alpha_3"], ["literal", CFC_COUNTRY_CODES]],
            COUNTRY_HIGHLIGHT,
            "rgba(0,0,0,0)",
          ],
          "fill-opacity": 0.6,
        },
      },
      insertBefore
    );

    mapInstance.addLayer(
      {
        id: "cfc-country-borders",
        type: "line",
        source: "country-boundaries",
        "source-layer": "country_boundaries",
        paint: {
          "line-color": [
            "case",
            ["in", ["get", "iso_3166_1_alpha_3"], ["literal", CFC_COUNTRY_CODES]],
            "#9abb94",
            "rgba(0,0,0,0)",
          ],
          "line-width": 1,
          "line-opacity": 0.5,
        },
      },
      insertBefore
    );
  }

  function setupLayers(mapInstance: mapboxgl.Map) {
    ["cluster-count", "clusters", "project-pins"].forEach((id) => {
      if (mapInstance.getLayer(id)) mapInstance.removeLayer(id);
    });
    if (mapInstance.getSource("projects")) mapInstance.removeSource("projects");

    mapInstance.addSource("projects", {
      type: "geojson",
      data: buildGeoJSON(filteredProjects),
      cluster: true,
      clusterMaxZoom: 8,
      clusterRadius: 30,
    });

    // Cluster circles
    mapInstance.addLayer({
      id: "clusters",
      type: "circle",
      source: "projects",
      filter: ["has", "point_count"],
      paint: {
        "circle-color": "#374859",
        "circle-radius": [
          "step",
          ["get", "point_count"],
          14, 5, 18, 10, 22, 20, 26,
        ],
        "circle-stroke-width": 2,
        "circle-stroke-color": "white",
        "circle-opacity": 0.85,
      },
    });

    // Cluster count label
    mapInstance.addLayer({
      id: "cluster-count",
      type: "symbol",
      source: "projects",
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["get", "point_count_abbreviated"],
        "text-size": 12,
        "text-font": ["DIN Pro Medium", "Arial Unicode MS Bold"],
      },
      paint: {
        "text-color": "#ffffff",
      },
    });

    // Individual pins using symbol layer with custom icons
    mapInstance.addLayer({
      id: "project-pins",
      type: "symbol",
      source: "projects",
      filter: ["!", ["has", "point_count"]],
      layout: {
        "icon-image": [
          "case",
          ["==", ["get", "status"], "active"],
          "pin-active",
          "pin-completed",
        ],
        "icon-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          2, 0.6,
          5, 0.8,
          8, 1,
          12, 1.2,
        ],
        "icon-anchor": "bottom",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });
  }

  function setupInteractions(mapInstance: mapboxgl.Map) {
    // Hover on pins — show lightweight popup (only if nothing pinned)
    mapInstance.on("mouseenter", "project-pins", (e) => {
      mapInstance.getCanvas().style.cursor = "pointer";
      if (pinnedRef.current) return; // don't override pinned popup
      if (!e.features?.length) return;

      const feat = e.features[0];
      const coords = (feat.geometry as GeoJSON.Point).coordinates.slice() as [number, number];

      const point = e.point;
      const nearby = mapInstance.queryRenderedFeatures(
        [[point.x - 8, point.y - 8], [point.x + 8, point.y + 8]],
        { layers: ["project-pins"] }
      );

      if (popupRef.current) popupRef.current.remove();

      const isList = nearby.length > 1;
      const nearbyProps = nearby.map((f) => f.properties!);

      const popup = new mapboxgl.Popup({
        closeOnClick: false,
        closeButton: false,
        maxWidth: "360px",
        offset: 20,
      })
        .setLngLat(coords)
        .setHTML(isList ? buildMultiPopupListHTML(nearbyProps) : buildPinnedPopupHTML(feat.properties!))
        .addTo(mapInstance);

      if (isList) {
        attachMultiPopupListeners(popup.getElement()!, nearbyProps);
      }

      popupRef.current = popup;
    });

    mapInstance.on("mouseleave", "project-pins", () => {
      mapInstance.getCanvas().style.cursor = "";
      if (pinnedRef.current) return; // don't close pinned popup
      if (popupRef.current) {
        popupRef.current.remove();
        popupRef.current = null;
      }
    });

    // Click pin — pin the popup open with full detail card
    mapInstance.on("click", "project-pins", (e) => {
      if (!e.features?.length) return;
      const feat = e.features[0];
      const coords = (feat.geometry as GeoJSON.Point).coordinates.slice() as [number, number];

      const point = e.point;
      const nearby = mapInstance.queryRenderedFeatures(
        [[point.x - 8, point.y - 8], [point.x + 8, point.y + 8]],
        { layers: ["project-pins"] }
      );

      if (popupRef.current) popupRef.current.remove();

      const isList = nearby.length > 1;
      const nearbyProps = nearby.map((f) => f.properties!);

      const popup = new mapboxgl.Popup({
        closeOnClick: false,
        closeButton: false,
        maxWidth: "360px",
        offset: 20,
      })
        .setLngLat(coords)
        .setHTML(isList ? buildMultiPopupListHTML(nearbyProps) : buildPinnedPopupHTML(feat.properties!))
        .addTo(mapInstance);

      if (isList) {
        attachMultiPopupListeners(popup.getElement()!, nearbyProps);
      }

      popup.on("close", () => {
        pinnedRef.current = false;
        popupRef.current = null;
      });

      popupRef.current = popup;
      pinnedRef.current = true;

      mapInstance.flyTo({
        center: coords,
        zoom: Math.max(mapInstance.getZoom(), 6),
        duration: 600,
      });
    });

    // Cluster hover
    mapInstance.on("mouseenter", "clusters", () => {
      mapInstance.getCanvas().style.cursor = "pointer";
    });
    mapInstance.on("mouseleave", "clusters", () => {
      mapInstance.getCanvas().style.cursor = "";
    });

    // Click cluster — zoom in
    mapInstance.on("click", "clusters", (e) => {
      const features = mapInstance.queryRenderedFeatures(e.point, {
        layers: ["clusters"],
      });
      if (!features.length) return;
      const clusterId = features[0].properties!.cluster_id;
      const source = mapInstance.getSource("projects") as mapboxgl.GeoJSONSource;
      const coords = (features[0].geometry as GeoJSON.Point).coordinates as [number, number];
      source.getClusterExpansionZoom(clusterId, (err, zoom) => {
        if (err || zoom == null) return;
        mapInstance.flyTo({ center: coords, zoom: zoom + 1, duration: 500 });
      });
    });

    // Click empty — close popup
    mapInstance.on("click", (e) => {
      const pins = mapInstance.queryRenderedFeatures(e.point, {
        layers: ["project-pins", "clusters"],
      });
      if (!pins.length && popupRef.current) {
        popupRef.current.remove();
        popupRef.current = null;
        pinnedRef.current = false;
      }
    });
  }

  // Init map
  useEffect(() => {
    if (map.current || !mapContainer.current) return;

    const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
    if (!token) {
      console.error("Missing NEXT_PUBLIC_MAPBOX_TOKEN");
      return;
    }
    mapboxgl.accessToken = token;

    const mapInstance = new mapboxgl.Map({
      container: mapContainer.current,
      style: "mapbox://styles/mapbox/light-v11",
      center: [20, 10],
      zoom: 2.2,
      // The bounds below set the real floor: the world always fills the frame.
      minZoom: 0,
      maxZoom: 15,
      projection: "mercator",
      // One world only. The bounds stop the map zooming out past the frame width,
      // so wide screens never show a second copy of the U.S.
      renderWorldCopies: false,
      maxBounds: [[-180, -85], [180, 85]],
      attributionControl: false,
    });

    mapInstance.addControl(
      new mapboxgl.NavigationControl({ showCompass: false }),
      "bottom-right"
    );

    // The starting view. Frames 600px and wider fit every pin, clear of the frame edges and
    // the stats box. A phone frame is too narrow for that, so it starts closer in and is
    // nudged until no cluster is cut by an edge.
    const pins = filteredProjects.flatMap((p): [number, number][] =>
      p.lat && p.lng ? [[p.lng, p.lat]] : []
    );
    const clusters = clusterIndex(pins, 30, 8); // the "projects" source's cluster settings
    let resizeWatch: ResizeObserver | undefined;
    const fitStart = () => {
      if (pins.length === 0) return;
      const bounds = new mapboxgl.LngLatBounds();
      pins.forEach((p) => bounds.extend(p));
      const clear = 34; // a cluster circle's radius plus a small gap
      const phone = mapInstance.getContainer().clientWidth < 600;
      const floor = phone ? 1.5 : 0;
      let zoomCap = 8;
      let lastZoom: number | null = null;
      for (let i = 0; i < 80; i++) {
        mapInstance.fitBounds(bounds, { padding: clear + 6, maxZoom: zoomCap, duration: 0 });
        if (mapInstance.getZoom() < floor) mapInstance.setZoom(floor);
        const zoom = mapInstance.getZoom();
        const box = statsRef.current?.getBoundingClientRect();
        const frame = mapInstance.getContainer().getBoundingClientRect();
        // Sliding the view down by s keeps every pin clear when top <= s <= bottom.
        // edge is the same test against the top edge alone, ignoring the stats box.
        let top = -Infinity;
        let edge = -Infinity;
        let bottom = Infinity;
        pins.forEach((p) => {
          const pt = mapInstance.project(p);
          const underBox = box && pt.x < box.right - frame.left + clear;
          top = Math.max(top, (underBox ? box.bottom - frame.top + clear : clear) - pt.y);
          edge = Math.max(edge, clear - pt.y);
          bottom = Math.min(bottom, frame.height - clear - pt.y);
        });
        const fits = top <= bottom;
        // Zoom out a step and try again, until it fits or the map will not zoom out further.
        const stuck = lastZoom !== null && zoom > lastZoom - 0.001;
        if (!fits && !stuck && i < 79) {
          lastZoom = zoom;
          zoomCap = zoom - 0.05;
          continue;
        }
        // When nothing fits, keep the pins inside the frame before clearing the box.
        const slide = fits
          ? Math.min(Math.max(0, top), bottom)
          : edge <= bottom
            ? bottom
            : (edge + bottom) / 2;
        if (slide !== 0) mapInstance.panBy([0, -slide], { duration: 0 });
        break;
      }
      if (phone) {
        // Cluster circle radius by count, plus its 2px outline. A single pin's icon stands
        // up to 22px above its point.
        const radius = (n: number) => (n < 2 ? 22 : (n < 5 ? 14 : n < 10 ? 18 : n < 20 ? 22 : 26) + 2);
        nudgeClear(mapInstance, discsAt(clusters, mapInstance.getZoom(), radius), {
          avoid: statsRef.current?.getBoundingClientRect(),
        });
      }
    };

    mapInstance.on("load", () => {
      // Defer interaction listeners so initial fitBounds doesn't trigger them
      setTimeout(() => {
        const hideTitle = () => setMapInteracted(true);
        mapInstance.on("dragstart", hideTitle);
        mapInstance.on("zoomstart", hideTitle);
        mapInstance.on("pitchstart", hideTitle);
      }, 500);
      // Register pin icons
      const activePin = createPinImage(PIN_COLORS.active, 24);
      const completedPin = createPinImage(PIN_COLORS.completed, 24);

      mapInstance.addImage("pin-active", activePin);
      mapInstance.addImage("pin-completed", completedPin);

      setupCountryHighlights(mapInstance);
      setupLayers(mapInstance);
      setupInteractions(mapInstance);

      fitStart();
      // Turning a phone sideways changes the frame width. Refit the way a fresh load would.
      let lastWidth = mapInstance.getContainer().clientWidth;
      resizeWatch = new ResizeObserver(() => {
        const width = mapInstance.getContainer().clientWidth;
        if (width === lastWidth) return;
        lastWidth = width;
        mapInstance.resize();
        fitStart();
      });
      resizeWatch.observe(mapInstance.getContainer());

      setMapReady(true);
    });

    map.current = mapInstance;

    return () => {
      resizeWatch?.disconnect();
      if (popupRef.current) popupRef.current.remove();
      mapInstance.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update data on filter/search change
  useEffect(() => {
    if (!map.current || !mapReady) return;
    const source = map.current.getSource("projects") as mapboxgl.GeoJSONSource;
    if (source) {
      source.setData(buildGeoJSON(filteredProjects));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, searchQuery, mapReady]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100dvh",
        width: "100%",
        overflow: "hidden",
      }}
    >
      {/* Map */}
      <div style={{ flex: 1, position: "relative" }}>
        <div
          ref={mapContainer}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
          }}
        />

        {/* Map title — fades on interaction */}
        <h1
          style={{
            position: "absolute",
            top: "30%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 4,
            fontSize: "clamp(2rem, 5vw, 4rem)",
            fontWeight: 800,
            letterSpacing: "0.15em",
            color: "#374859",
            textTransform: "uppercase",
            opacity: mapInteracted ? 0 : 1,
            transition: "opacity 0.6s ease",
            pointerEvents: "none",
            userSelect: "none",
            margin: 0,
          }}
        >
          Projects
        </h1>

        {/* Top-left: Stats + Search */}
        <div
          style={{
            position: "absolute",
            top: 12,
            left: 12,
            zIndex: 5,
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          {/* Stats bar */}
          <div
            style={{
              background: "rgba(255,255,255,0.95)",
              borderRadius: "10px",
              padding: "10px 14px",
              boxShadow: "0 2px 12px rgba(0,0,0,0.1)",
              border: "1px solid #d6d6d6",
              display: "grid",
              gridTemplateColumns: "auto auto auto",
              gap: "12px",
              alignItems: "center",
              fontFamily: "var(--font-lato), Lato, sans-serif",
            }}
            className="stats-bar"
            ref={statsRef}
          >
            <div>
              <span style={{ fontWeight: 700, fontSize: "18px", color: "#374859" }}>
                {portfolioCompleted}
              </span>
              <span style={{ fontSize: "11px", color: "#999", marginLeft: "4px" }}>
                Completed
              </span>
            </div>
            <div
              style={{ width: "1px", height: "20px", background: "#d6d6d6" }}
              className="stats-divider"
            />
            <div>
              <span style={{ fontWeight: 700, fontSize: "18px", color: "#374859" }}>
                {portfolioActive}
              </span>
              <span style={{ fontSize: "11px", color: "#999", marginLeft: "4px" }}>
                Active
              </span>
            </div>
            <div>
              <span style={{ fontWeight: 700, fontSize: "18px", color: "#374859" }}>
                {countries}
              </span>
              <span style={{ fontSize: "11px", color: "#999", marginLeft: "4px" }}>
                Countries
              </span>
            </div>
            <div
              style={{ width: "1px", height: "20px", background: "#d6d6d6" }}
              className="stats-divider"
            />
            <div>
              <span style={{ fontWeight: 600, fontSize: "13px", color: "#374859" }}>
                {yearRange}
              </span>
            </div>
          </div>

        </div>

        {/* Bottom-left: Legend (collapsible on mobile) */}
        <div
          style={{
            position: "absolute",
            bottom: 20,
            left: 12,
            zIndex: 5,
            background: "rgba(255,255,255,0.95)",
            borderRadius: "10px",
            boxShadow: "0 2px 12px rgba(0,0,0,0.1)",
            border: "1px solid #d6d6d6",
            fontFamily: "var(--font-lato), Lato, sans-serif",
            overflow: "hidden",
          }}
        >
          {/* Legend toggle header */}
          <button
            onClick={() => setLegendOpen(!legendOpen)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              width: "100%",
              padding: "10px 14px",
              border: "none",
              background: "none",
              cursor: "pointer",
              fontSize: "10px",
              fontWeight: 700,
              textTransform: "uppercase",
              letterSpacing: "1.5px",
              color: "#999",
            }}
          >
            <span>Legend</span>
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              fill="none"
              stroke="#999"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{
                transform: legendOpen ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.2s",
              }}
            >
              <path d="M2 4l3 3 3-3" />
            </svg>
          </button>

          {/* Legend content */}
          <div
            style={{
              maxHeight: legendOpen ? "200px" : "0px",
              overflow: "hidden",
              transition: "max-height 0.25s ease",
              padding: legendOpen ? "0 14px 10px" : "0 14px",
            }}
          >
            {/* Active pin */}
            <button
              onClick={() =>
                setStatusFilter(statusFilter === "active" ? "all" : "active")
              }
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                marginBottom: "6px",
                cursor: "pointer",
                border: "none",
                background: "none",
                padding: "2px 0",
                opacity: statusFilter === "completed" ? 0.4 : 1,
                transition: "opacity 0.2s",
              }}
            >
              <span
                style={{
                  width: 12,
                  height: 16,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg width="12" height="16" viewBox="0 0 12 16">
                  <path
                    d="M6 0C2.7 0 0 2.7 0 6c0 4.5 6 10 6 10s6-5.5 6-10c0-3.3-2.7-6-6-6z"
                    fill={PIN_COLORS.active}
                  />
                  <circle cx="6" cy="6" r="2.5" fill="white" fillOpacity="0.9" />
                </svg>
              </span>
              <span style={{ fontSize: "12px", color: "#374859", fontWeight: 600 }}>
                Active Projects
              </span>
              <span
                style={{
                  fontSize: "11px",
                  color: "#999",
                  fontWeight: 400,
                }}
              >
                ({activeCount})
              </span>
            </button>

            {/* Completed pin */}
            <button
              onClick={() =>
                setStatusFilter(
                  statusFilter === "completed" ? "all" : "completed"
                )
              }
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                marginBottom: "8px",
                cursor: "pointer",
                border: "none",
                background: "none",
                padding: "2px 0",
                opacity: statusFilter === "active" ? 0.4 : 1,
                transition: "opacity 0.2s",
              }}
            >
              <span
                style={{
                  width: 12,
                  height: 16,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg width="12" height="16" viewBox="0 0 12 16">
                  <path
                    d="M6 0C2.7 0 0 2.7 0 6c0 4.5 6 10 6 10s6-5.5 6-10c0-3.3-2.7-6-6-6z"
                    fill={PIN_COLORS.completed}
                  />
                  <circle cx="6" cy="6" r="2.5" fill="white" fillOpacity="0.9" />
                </svg>
              </span>
              <span style={{ fontSize: "12px", color: "#374859", fontWeight: 600 }}>
                Completed Projects
              </span>
              <span
                style={{
                  fontSize: "11px",
                  color: "#999",
                  fontWeight: 400,
                }}
              >
                ({completedCount})
              </span>
            </button>

            {/* Country fill legend */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                borderTop: "1px solid #e8e8e8",
                paddingTop: "6px",
              }}
            >
              <span
                style={{
                  width: 14,
                  height: 10,
                  background: COUNTRY_HIGHLIGHT,
                  border: "1px solid #9abb94",
                  borderRadius: "2px",
                  display: "inline-block",
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: "11px", color: "#999" }}>
                Countries where CfC has worked
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function attachMultiPopupListeners(popupEl: HTMLElement, propsList: Record<string, any>[]) {
  function bindRows() {
    popupEl.querySelectorAll<HTMLElement>("[data-project-idx]").forEach((row) => {
      row.addEventListener("pointerup", (e) => {
        e.stopPropagation();
        const idx = Number(row.dataset.projectIdx);
        const p = propsList[idx];
        if (!p) return;
        const content = popupEl.querySelector(".mapboxgl-popup-content");
        if (!content) return;
        content.innerHTML = buildPinnedPopupHTML(p, { backButton: true });
        bindBack();
      });
    });
  }

  function bindBack() {
    const backBtn = popupEl.querySelector<HTMLElement>("[data-back-btn]");
    if (backBtn) {
      backBtn.addEventListener("pointerup", (e) => {
        e.stopPropagation();
        const content = popupEl.querySelector(".mapboxgl-popup-content");
        if (!content) return;
        content.innerHTML = buildMultiPopupListHTML(propsList);
        bindRows();
      });
    }
  }

  bindRows();
}

