"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MapContainer, Marker, Polyline, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import MapBasemap, { MapTileFeedback } from "./MapBasemap";
import "./leafletMap.css";
import { app, auth } from "@/lib/firebase";
import { FIREBASE_CLIENT_PROJECTS } from "@/lib/firebaseClientConfig";
import { createMapNavigationSession, mapPoint, routeCoordinates } from "@/lib/mapNavigationResources";
import { subscribeSessionEnding } from "@/lib/sessionLogout";

const mapNavigation = createMapNavigationSession(auth, subscribeSessionEnding, { minRequestIntervalMs: 1100 });
const OSRM_DEMO_ENABLED = app.options.projectId === FIREBASE_CLIENT_PROJECTS.staging;
const EMPTY_ROUTE = [];
const ORIGIN_ICON = routePin("A", "route-pin--origin");
const DESTINATION_ICON = routePin("B", "route-pin--destination");

function routePin(letter, className) {
  return L.divIcon({
    className: "route-map-pin " + className,
    html: '<span aria-hidden="true">' + letter + "</span>",
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -14],
  });
}

function fitRoute(map, start, destination) {
  if (start && destination) {
    map.fitBounds([start, destination], { padding: [32, 32], maxZoom: 16, animate: false });
  } else if (destination || start) {
    map.setView(destination || start, 16, { animate: false });
  }
}

function RouteViewport({ owner, start, destination, centerRequest, onTileStatusChange }) {
  const map = useMap();
  const centerRequestSeen = useRef(centerRequest);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const resources = mapNavigation.forUser(owner);
    const key = [start?.join(",") || "", destination?.join(",") || ""].join(";");
    const remember = () => {
      if (!resources || mapNavigation.forUser(owner) !== resources) return;
      const point = map.getCenter();
      resources.saveCamera(key, { center: [point.lat, point.lng], zoom: map.getZoom() });
    };

    const initialFrame = requestAnimationFrame(() => {
      map.invalidateSize({ pan: false, debounceMoveend: true });
      const camera = resources?.getCamera(key);
      if (camera) map.setView(camera.center, camera.zoom, { animate: false });
      else fitRoute(map, start, destination);
      map.on("moveend", remember);
      setReady(true);
    });

    let resizeFrame;
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => map.invalidateSize({ pan: false, debounceMoveend: true }));
    });
    resize?.observe(map.getContainer());

    return () => {
      cancelAnimationFrame(initialFrame);
      cancelAnimationFrame(resizeFrame);
      resize?.disconnect();
      map.off("moveend", remember);
    };
  }, [map, owner, start, destination]);

  useEffect(() => {
    if (centerRequestSeen.current === centerRequest) return;
    centerRequestSeen.current = centerRequest;
    fitRoute(map, start, destination);
  }, [map, start, destination, centerRequest]);

  return ready ? <MapBasemap onStatusChange={onTileStatusChange} /> : null;
}

const RouteMap = memo(function RouteMap({ owner, start, destination, centerRequest, onTileStatusChange, route }) {
  return <MapContainer center={destination || start} zoom={15} className="h-full w-full" preferCanvas>
    <RouteViewport owner={owner} start={start} destination={destination}
      centerRequest={centerRequest} onTileStatusChange={onTileStatusChange} />
    {route.length > 1 ? <Polyline positions={route} pathOptions={{ color: "#1d4ed8", weight: 5, opacity: 0.88 }} /> : null}
    {start ? <Marker position={start} icon={ORIGIN_ICON} title="Origem da rota">
      <Popup>Origem da rota</Popup>
    </Marker> : null}
    {destination ? <Marker position={destination} icon={DESTINATION_ICON} title="Destino do pedido">
      <Popup>Destino do pedido</Popup>
    </Marker> : null}
  </MapContainer>;
});

const action = "inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50";

function gpsMessage(code) {
  if (code === 1) return "O acesso à localização foi negado. Confira a permissão do navegador.";
  if (code === 3) return "A localização demorou para responder. Tente novamente.";
  return "Não foi possível identificar sua localização.";
}

export default function MapinhaModal({ open, onClose, pedidoLocal, aceiteLocal, allowRoute = false, titulo = "Mapa do pedido" }) {
  const [sessionOwner] = useState(() => auth.currentUser);
  const owner = sessionOwner === auth.currentUser ? sessionOwner : null;
  const visible = Boolean(open && owner);
  const [tileStatus, setTileStatus] = useState("loading");
  const [centerRequest, setCenterRequest] = useState(0);
  const [routeResult, setRouteResult] = useState(null);
  const [routeAttempt, setRouteAttempt] = useState(0);
  const [requestedRoute, setRequestedRoute] = useState("");
  const [startLocal, setStartLocal] = useState(null);
  const [loadingStart, setLoadingStart] = useState(false);
  const [locationError, setLocationError] = useState("");
  const locationRequest = useRef(null);
  const closeHandler = useRef(onClose);
  const returnButton = useRef(null);

  useEffect(() => { closeHandler.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!visible) return;
    const previous = document.body.style.overflow;
    const previousFocus = document.activeElement;
    const closeOnEscape = (event) => { if (event.key === "Escape") closeHandler.current(); };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    returnButton.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", closeOnEscape);
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    setStartLocal(null);
    setLoadingStart(false);
    setLocationError("");
    setRequestedRoute("");
    return () => { locationRequest.current = null; };
  }, [visible]);

  const [startLat, startLng] = (allowRoute && (mapPoint(aceiteLocal?.lat, aceiteLocal?.lng)
    || mapPoint(startLocal?.lat, startLocal?.lng))) || EMPTY_ROUTE;
  const [destinationLat, destinationLng] = mapPoint(pedidoLocal?.lat, pedidoLocal?.lng) || EMPTY_ROUTE;
  const start = useMemo(() => mapPoint(startLat, startLng), [startLat, startLng]);
  const destination = useMemo(() => mapPoint(destinationLat, destinationLng), [destinationLat, destinationLng]);

  const routeTarget = allowRoute && OSRM_DEMO_ENABLED ? routeCoordinates(start, destination) : "";
  const routeKey = routeTarget === requestedRoute ? routeTarget : "";
  useEffect(() => {
    if (!visible || !routeKey || !owner) return;
    const resources = mapNavigation.forUser(owner);
    if (!resources) return;
    const request = resources.acquireRoute(routeKey);
    let active = true;
    const commit = (result) => {
      if (active && mapNavigation.forUser(owner) === resources) {
        setRouteResult({ owner, routeKey, routeAttempt, ...result });
      }
    };
    void request.promise.then((result) => commit(result), (error) => commit({
      error: error?.message === "map_route_cooldown" ? "cooldown" : "unavailable",
    }));
    return () => {
      active = false;
      request.release();
    };
  }, [visible, routeKey, routeAttempt, owner]);

  const currentRoute = routeResult?.owner === owner && routeResult?.routeKey === routeKey && routeResult?.routeAttempt === routeAttempt
    ? routeResult : null;

  function usarMinhaLocalizacao() {
    if (!allowRoute || !OSRM_DEMO_ENABLED || locationRequest.current || !owner) return;
    if (!navigator.geolocation) {
      setLocationError("Seu navegador não oferece acesso à localização.");
      return;
    }
    const request = {};
    locationRequest.current = request;
    setLoadingStart(true);
    setLocationError("");
    const finish = (position, code) => {
      if (locationRequest.current !== request || auth.currentUser !== owner) return;
      locationRequest.current = null;
      const point = mapPoint(position?.coords.latitude, position?.coords.longitude);
      if (point) {
        setStartLocal({ lat: point[0], lng: point[1] });
        setRequestedRoute(routeCoordinates(point, destination));
      }
      else setLocationError(gpsMessage(code));
      setLoadingStart(false);
    };
    navigator.geolocation.getCurrentPosition(finish, (error) => finish(null, error.code), { enableHighAccuracy: true, timeout: 10000 });
  }

  const directionsUrl = allowRoute ? googleMapsUrl(start, destination) : null;
  if (!visible || typeof document === "undefined") return null;
  const modalRoot = document.getElementById("modal-root") || document.body;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Mapa do pedido"
      className="fixed inset-0 z-[9000] flex h-dvh min-h-0 flex-col bg-white text-slate-950">
      <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button ref={returnButton} type="button" className={action} onClick={onClose} aria-label="Voltar">
          <span aria-hidden="true">←</span>
        </button>
        <h2 className="min-w-0 flex-1 truncate text-base font-extrabold">{titulo}</h2>
        {destination ? <button type="button" className={action} onClick={() => setCenterRequest((value) => value + 1)}>Centralizar</button> : null}
      </header>

      <div className="relative isolate min-h-0 flex-1 bg-slate-100">
        {destination ? <>
          <RouteMap owner={owner} start={start} destination={destination} route={currentRoute?.positions || EMPTY_ROUTE}
            centerRequest={centerRequest} onTileStatusChange={setTileStatus} />
          <div className="absolute inset-x-3 top-3 z-[1000] mx-auto max-w-md">
            <MapTileFeedback status={tileStatus} onBack={onClose} backLabel="Voltar" />
          </div>
        </> : <p className="p-4 text-sm text-slate-700">A localização deste pedido ainda não está disponível.</p>}
      </div>

      {destination ? <section aria-label={allowRoute ? "Rota do atendimento" : "Localização aproximada"}
        className="max-h-[40dvh] shrink-0 overflow-y-auto overscroll-contain border-t border-slate-200 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {!allowRoute ? <p className="text-sm text-slate-700">A posição no mapa é aproximada.</p> : null}
        {currentRoute?.distKm != null || currentRoute?.durMin != null ? <p className="mb-2 text-sm font-bold">
          {currentRoute.distKm != null ? currentRoute.distKm.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " km" : ""}
          {currentRoute.distKm != null && currentRoute.durMin != null ? " · " : ""}
          {currentRoute.durMin != null ? Math.round(currentRoute.durMin) + " min" : ""}
        </p> : null}
        {currentRoute?.positions ? <p className="mb-2 text-xs text-slate-600">
          Rota por <a href="https://project-osrm.org/" className="underline">OSRM</a>
          {" · "}<a href="https://www.openstreetmap.org/fixthemap" className="underline">Corrigir o mapa</a>
        </p> : null}
        {routeKey && !currentRoute ? <p role="status" className="mb-2 text-sm text-slate-600">Calculando rota…</p> : null}
        {currentRoute?.error ? (
          <div className="mb-2 flex flex-wrap items-center gap-x-2 text-sm text-amber-950">
            <p role="status">{currentRoute.error === "cooldown" ? "Aguarde um instante antes de traçar outra rota." : "Não foi possível carregar a rota."}</p>
            <button type="button" className="min-h-10 font-bold underline" onClick={() => setRouteAttempt((value) => value + 1)}>
              Tentar novamente
            </button>
          </div>
        ) : null}
        {locationError ? <p role="status" className="mb-2 text-sm text-rose-800">{locationError}</p> : null}
        {allowRoute && OSRM_DEMO_ENABLED && !routeKey ? <p className="mb-2 text-xs text-slate-600">
          Ao traçar a rota, os pontos são enviados ao serviço OSRM para calcular o trajeto.
        </p> : null}
        {directionsUrl ? <div className="flex flex-wrap gap-2">
          {OSRM_DEMO_ENABLED && !start ? <button type="button" className={action} disabled={loadingStart} onClick={usarMinhaLocalizacao}>
            {loadingStart ? "Consultando localização…" : "Traçar rota da minha localização"}
          </button> : null}
          {routeTarget && !routeKey ? <button type="button" className={action} onClick={() => setRequestedRoute(routeTarget)}>
            Traçar rota no mapa
          </button> : null}
          <a href={directionsUrl} target="_blank" rel="noreferrer" className={action}>Abrir rota no Google Maps</a>
        </div> : null}
      </section> : null}
    </div>,
    modalRoot,
  );
}

function googleMapsUrl(origin, destination) {
  if (!destination) return null;
  const originParameter = origin ? "&origin=" + origin.join(",") : "";
  return "https://www.google.com/maps/dir/?api=1&destination=" + destination.join(",")
    + originParameter + "&travelmode=driving";
}
