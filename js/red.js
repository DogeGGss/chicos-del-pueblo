/* ==========================================================
   Mapa de la red — lógica del prototipo (todo en memoria)
   ========================================================== */
(function () {
  "use strict";

  var TIPOS = window.RED_TIPOS;
  var CONVOCATORIAS = window.RED_CONVOCATORIAS;
  // opciones del cuestionario de la red
  var PERSONERIAS = window.RED_PERSONERIAS, ACTIVIDADES = window.RED_ACTIVIDADES, ALCANCES = window.RED_ALCANCES;
  var REDES = window.RED_REDES, ESPACIOS = window.RED_ESPACIOS, SUELDOS = window.RED_SUELDOS;
  var FONDOS_PUBLICOS = window.RED_FONDOS_PUBLICOS, FONDOS_PRIVADOS = window.RED_FONDOS_PRIVADOS;
  var LOC_AR = window.RED_LOC_AR;   // localidades oficiales por provincia (js/red-localidades.js)
  var INDICE_LOC = {};              // "provincia|nombre sin tildes" -> [nombre, lat, lng]
  var HOY = "2026-09-25";
  var MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  var CAMPOS_LABEL = {
    nombre: "Nombre", provincia: "Provincia", tipos: "Tipos", tipoOtro: "Tipo (otro)", personeria: "Personería", personeriaDetalle: "Personería (detalle)",
    referente: "Referente", referenteRol: "Rol del referente", descripcion: "Descripción",
    actividades: "Actividades", actividadesOtras: "Otras actividades", participantes: "Personas que participan",
    educadorxs: "Educadorxs", whatsappPublico: "Quién ve el WhatsApp", localidad: "Localidad", espacio: "Espacio físico",
    espacioInfo: "Espacio (detalle)", sueldos: "Sueldos", sueldosInfo: "Sueldos (detalle)", fondosPublicos: "Fondos públicos",
    fondosPublicosDetalle: "Fondos públicos (detalle)", financiamientoPrivado: "Financiamiento privado",
    lat: "Ubicación en el mapa",
    telefono: "Teléfono", correo: "Correo", redes: "Redes",
  };

  /* ---------------- estado ---------------- */
  var orgs = [];
  var solicitudes = [];   // pedidos de acceso de organizaciones que quieren sumarse
  // financiamiento privado: ahora es solo sí o no (los datos viejos traían de dónde provenía)
  function recibePrivado(o) {
    if (o.financiamientoPrivado) return o.financiamientoPrivado;
    var f = o.fondosPrivados || [];
    if (f.some(function (k) { return k !== "ninguno"; })) return "si";
    return f.indexOf("ninguno") !== -1 ? "no" : "";
  }
  window.RED_ORGS.forEach(function (o) {
    var copia = clone(o);
    // ya no se pide dirección: cada casa se ubica solo por su localidad
    copia.direccion = ""; copia.ubicacionPublica = "zona"; copia.ubicacionRed = "zona";
    copia.actividades = (copia.actividades || []).filter(function (k) { return ACTIVIDADES[k]; });
    copia.financiamientoPrivado = recibePrivado(copia);
    if (copia.estado === "pendiente") {
      solicitudes.push({ id: "sol-" + copia.id, datos: copia, email: copia.emailSolicitud,
        mensaje: copia.mensaje, fecha: copia.actualizada });
    } else {
      orgs.push(copia);
    }
  });
  var avisos = window.RED_AVISOS.map(clone);
  var usuarios = window.RED_USUARIOS.map(clone);   // lista de cuentas habilitadas
  var sesion = null;      // { email, nombre, rol: "org" | "coord", orgId }
  var rol = "visitante";
  var vista = "mapa";
  var seleccionId = null;
  var avisoFiltro = "";
  var ordenAvisos = "cerca";   // para organizaciones: por cercanía (por defecto) o por fecha
  var avisosAbiertos = {};   // avisos con la lista completa de respuestas desplegada
  var ultimoPedido = null;       // nombre de la organización del último pedido enviado
  var emailRechazado = "";       // cuenta no habilitada con la que se intentó ingresar
  var nOrg = 1000;
  var filtro = { q: "", prov: "", tipos: {} };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function norm(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  }
  Object.keys(LOC_AR).forEach(function (p) {
    LOC_AR[p].l.forEach(function (l) { INDICE_LOC[p + "|" + norm(l[0])] = l; });
  });
  function localidadOficial(prov, nombre) { return INDICE_LOC[prov + "|" + norm(String(nombre || "").trim())] || null; }
  // centro de una localidad; null si es una que escribieron a mano y no está en la lista
  function centroLocalidad(prov, nombre) {
    var l = localidadOficial(prov, nombre);
    return l ? { lat: l[1], lng: l[2] } : null;
  }
  /* Contorno de una localidad: se pide a OpenStreetMap (Nominatim) desde el navegador de quien usa la
     página, una vez por localidad, y se guarda para no volver a pedirlo. Si no hay contorno, se usa un
     círculo alrededor del centro de la localidad. */
  var CONTORNOS = {};
  // nombres a probar: la lista oficial a veces divide una localidad ("Don Torcuato Este" / "Oeste")
  // que en OpenStreetMap es una sola ("Don Torcuato"), o le agrega una aclaración entre paréntesis
  function nombresAProbar(nombre) {
    var sinParen = nombre.replace(/\s*\([^)]*\)\s*/g, " ").trim();
    var sinPunto = sinParen.replace(/\s+(Este|Oeste|Norte|Sur|Centro)$/i, "").trim();
    return [nombre, sinParen, sinPunto].filter(function (n, k, a) { return n && a.indexOf(n) === k; });
  }
  // devuelve { geo, nombre } (nombre: con qué localidad de OpenStreetMap coincidió) o null
  function contornoLocalidad(prov, nombre) {
    var clave = prov + "|" + norm(nombre);
    if (CONTORNOS[clave]) return CONTORNOS[clave];
    try {
      var guardado = window.localStorage.getItem("cdp_contorno2|" + clave);
      if (guardado) return (CONTORNOS[clave] = Promise.resolve(JSON.parse(guardado)));
    } catch (e) { /* sin almacenamiento */ }
    var centro = centroLocalidad(prov, nombre);
    var OSM = "https://nominatim.openstreetmap.org/";
    var COMUN = "format=jsonv2&polygon_geojson=1&polygon_threshold=0.0003&accept-language=es";
    function esArea(x) { return x && x.geojson && /Polygon/.test(x.geojson.type); }
    // que quede cerca de la localidad elegida (evita homónimos de otra provincia)
    function cerca(x) { return !centro || Math.abs(+x.lat - centro.lat) < 0.4 && Math.abs(+x.lon - centro.lng) < 0.4; }
    function pedir(url) { return fetch(url).then(function (r) { return r.ok ? r.json() : null; }); }
    function buscar(params) {
      return pedir(OSM + "search?" + COMUN + "&countrycodes=ar&limit=5&" + params).then(function (lista) {
        return (lista || []).filter(function (x) { return esArea(x) && cerca(x); })[0] || null;
      });
    }
    var q = encodeURIComponent;
    var estado = prov === "Ciudad Autónoma de Buenos Aires" ? "Buenos Aires" : prov;
    var intentos = [];
    nombresAProbar(nombre).forEach(function (n) {
      intentos.push(function () { return buscar("city=" + q(n) + "&state=" + q(estado) + "&country=Argentina"); });
      intentos.push(function () { return buscar("q=" + q(n + ", " + prov + ", Argentina")); });
    });
    // último intento: qué área de OpenStreetMap contiene el centro de la localidad, si se llama parecido
    if (centro) [14, 13, 12].forEach(function (zoom) {
      intentos.push(function () {
        return pedir(OSM + "reverse?" + COMUN + "&zoom=" + zoom + "&lat=" + centro.lat + "&lon=" + centro.lng).then(function (x) {
          var base = norm(nombresAProbar(nombre).pop());
          return esArea(x) && norm(x.name).indexOf(base) !== -1 ? x : null;
        });
      });
    });
    function probar(k) {   // uno por vez, para no saturar el servicio
      if (k >= intentos.length) return Promise.resolve(null);
      return intentos[k]().then(function (r) { return r || probar(k + 1); });
    }
    CONTORNOS[clave] = probar(0)
      .then(function (r) {
        var res = r ? { geo: r.geojson, nombre: r.name || nombre } : null;
        try { if (res && JSON.stringify(res).length < 300000) window.localStorage.setItem("cdp_contorno2|" + clave, JSON.stringify(res)); } catch (e) { /* sin lugar */ }
        return res;
      })
      .catch(function () { delete CONTORNOS[clave]; return null; });
    return CONTORNOS[clave];
  }

  // dibuja el área de la localidad en una capa (contorno, o un círculo si no se encontró) y la encuadra
  var ESTILO_AREA = { color: "#13739F", weight: 2.5, fillColor: "#63C2EB", fillOpacity: .25, interactive: false };
  function dibujarArea(mapaX, capa, prov, nombre, centro, encuadrar) {
    capa.clearLayers();
    if (!nombre) return Promise.resolve(null);
    var pedido = { prov: prov, nombre: nombre };
    capa._pedido = pedido;
    return contornoLocalidad(prov, nombre).then(function (res) {
      if (capa._pedido !== pedido) return null;   // mientras tanto eligieron otra localidad
      var geo = res ? res.geo : null;
      var forma = geo ? L.geoJSON(geo, { style: function () { return ESTILO_AREA; } })
        : centro ? L.circle([centro.lat, centro.lng], Object.assign({ radius: 2500, dashArray: "5 5" }, ESTILO_AREA)) : null;
      if (!forma) return null;
      forma.addTo(capa);
      if (encuadrar) mapaX.fitBounds(forma.getBounds(), { padding: [20, 20], maxZoom: 14 });
      return { forma: forma, exacto: !!geo, nombreOsm: res ? res.nombre : "" };
    });
  }
  /* Buscador de localidades con el estilo de la página (en lugar de las sugerencias del navegador):
     al escribir aparece debajo la lista filtrada de la provincia elegida; se elige con el mouse,
     el dedo o las flechas y Enter. Al elegir, el campo dispara "change". */
  function comboLocalidad(input) {
    var prov = $(input.getAttribute("data-combo-prov"));
    var lista = document.createElement("ul");
    lista.className = "combo-lista";
    lista.id = input.id + "Lista";
    lista.setAttribute("role", "listbox");
    lista.hidden = true;
    input.insertAdjacentElement("afterend", lista);
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", lista.id);
    input.setAttribute("aria-expanded", "false");
    var opciones = [], activa = -1;
    function cerrar() {
      lista.hidden = true; activa = -1;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
    function marcarActiva(i) {
      var items = lista.querySelectorAll("[role=option]");
      if (!items.length) return;
      activa = (i + items.length) % items.length;
      items.forEach(function (li, k) { li.classList.toggle("is-activa", k === activa); li.setAttribute("aria-selected", k === activa ? "true" : "false"); });
      input.setAttribute("aria-activedescendant", items[activa].id);
      items[activa].scrollIntoView({ block: "nearest" });
    }
    function elegir(nombre) {
      input.value = nombre;
      cerrar();
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function abrir() {
      var p = LOC_AR[prov.value];
      var q = norm(input.value.trim());
      if (!p) {
        lista.innerHTML = '<li class="combo-vacio">Elegí primero la provincia.</li>';
      } else {
        var empiezan = [], contienen = [];
        p.l.forEach(function (l) {
          var n = norm(l[0]);
          if (!q || n.indexOf(q) === 0) empiezan.push(l[0]);
          else if (n.indexOf(q) !== -1) contienen.push(l[0]);
        });
        opciones = empiezan.concat(contienen);
        var total = opciones.length;
        opciones = opciones.slice(0, 80);
        lista.innerHTML = opciones.length
          ? opciones.map(function (nombre, i) {
              return '<li role="option" id="' + lista.id + "-" + i + '" aria-selected="false" data-valor="' + esc(nombre) + '">' + esc(nombre) + "</li>";
            }).join("") + (total > opciones.length ? '<li class="combo-vacio">Seguí escribiendo para ver más (' + total + " localidades)</li>" : "")
          : '<li class="combo-vacio">No hay localidades con ese nombre en ' + esc(prov.value) + ".</li>";
      }
      lista.style.top = (input.offsetTop + input.offsetHeight) + "px";   // justo debajo del campo
      lista.hidden = false;
      activa = -1;
      input.setAttribute("aria-expanded", "true");
    }
    input.addEventListener("focus", abrir);
    input.addEventListener("input", abrir);
    input.addEventListener("blur", function () { setTimeout(cerrar, 120); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (lista.hidden) abrir();
        marcarActiva(activa + (e.key === "ArrowDown" ? 1 : -1));
      } else if (e.key === "Enter" && !lista.hidden && activa >= 0) {
        e.preventDefault();
        elegir(opciones[activa]);
      } else if (e.key === "Escape" && !lista.hidden) {
        e.preventDefault();
        cerrar();
      }
    });
    // mousedown (no click) para elegir antes de que el campo pierda el foco
    lista.addEventListener("mousedown", function (e) {
      e.preventDefault();
      var li = e.target.closest("[data-valor]");
      if (li) elegir(li.getAttribute("data-valor"));
    });
    // el label envuelve el campo: que tocar la lista no vuelva a enfocarlo y reabrirla
    lista.addEventListener("click", function (e) { e.preventDefault(); });
  }
  document.querySelectorAll("[data-combo-prov]").forEach(comboLocalidad);
  // lo que no estaba en la encuesta y se completó a mano figura en o.inventados
  function marcaInventado(o, campo) {
    return (o.inventados || []).indexOf(campo) !== -1 ? ' <span class="inventado" title="Dato inventado: no estaba en la encuesta">inventado</span>' : "";
  }
  // de dónde sale la organización: la encuesta (real) o los datos de ejemplo (ficticia)
  function marcaOrigen(o) {
    if (o.ficticia) return ' <span class="inventado" title="Organización de ejemplo: no es real">ficticia</span>';
    return o.inventados ? ' <span class="real" title="Organización real: sus datos salen de la encuesta">real</span>' : "";
  }
  function fecha(iso) {
    var p = String(iso).split("-");
    return +p[2] + " " + MESES[+p[1] - 1];
  }
  // una organización puede ser de varios tipos; el ícono del mapa es el del primero
  function tipoLabel(o) {
    return (o.tipos || []).map(function (k) { return k === "otro" && o.tipoOtro ? o.tipoOtro : (TIPOS[k] || TIPOS.otro).label; }).join(", ");
  }
  function tipoIcono(o) { return o ? (TIPOS[(o.tipos || [])[0]] || TIPOS.otro).icono : "📍"; }
  function totalPersonas(p) { p = p || {}; return (+p.ninxs || 0) + (+p.jovenes || 0) + (+p.adultxs || 0); }
  // los datos internos del cuestionario los ve solo la coordinación (ni las otras organizaciones ni los visitantes)
  function veDatosInternos() { return rol === "coord"; }
  function plural(n, uno, varios) { return n + " " + (n === 1 ? uno : varios); }
  function orgById(id) {
    for (var i = 0; i < orgs.length; i++) if (orgs[i].id === id) return orgs[i];
    return null;
  }
  function miOrg() { return sesion && sesion.orgId ? orgById(sesion.orgId) : null; }
  function usuarioPorEmail(email) {
    email = String(email || "").trim().toLowerCase();
    for (var i = 0; i < usuarios.length; i++) if (usuarios[i].email === email) return usuarios[i];
    return null;
  }
  function emailValido(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }

  /* ---------------- toast ---------------- */
  var toastTimer;
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 3200);
  }

  /* ---------------- vistas (botones de la barra celeste) ---------------- */
  var botonesVista = Array.prototype.slice.call(document.querySelectorAll(".nav-vista"));
  var VISTAS = ["mapa", "agenda", "ficha", "acceso", "coord"];
  function mostrarVista(v, sinHash) {
    var boton = document.querySelector('.nav-vista[data-vista="' + v + '"]');
    if (!boton || boton.hidden) v = "mapa";
    vista = v;
    botonesVista.forEach(function (b) {
      var on = b.getAttribute("data-vista") === v;
      if (on) {
        b.setAttribute("aria-current", "true");
        b.scrollIntoView({ block: "nearest", inline: "nearest" });
      } else b.removeAttribute("aria-current");
      $(b.getAttribute("aria-controls")).hidden = !on;
    });
    if (!sinHash) history.replaceState(null, "", v === "mapa" ? location.pathname : "#" + v);
    if (v === "mapa" && mapa) setTimeout(function () { mapa.invalidateSize(); }, 0);
    if (v === "ficha") initMapaFicha();
    if (v === "agenda") initMapaAviso();
    window.scrollTo(0, 0);
  }
  botonesVista.forEach(function (b) {
    b.addEventListener("click", function () { mostrarVista(b.getAttribute("data-vista")); });
  });

  /* ---------------- sesión y roles ---------------- */
  // Prototipo: el ingreso con Google está simulado y la lista de cuentas vive en la página.
  // En la versión real, Google confirma la identidad y el servidor decide qué puede hacer cada cuenta.
  function iniciales(nombre) {
    return String(nombre || "?").split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0); }).join("").toUpperCase();
  }
  function renderSesion() {
    var box = $("navSesion");
    if (!sesion) {
      box.innerHTML = '<button type="button" id="btnIngresar"><span class="g-dot" aria-hidden="true">G</span>' +
        '<span>Ingresar<span class="g-texto"> con Google</span></span></button>';
      return;
    }
    box.innerHTML = window.CDPSesion.htmlSesion(datosSesion());
  }
  $("navSesion").addEventListener("click", function (e) {
    if (e.target.closest("#btnIngresar")) abrirIngreso();
    if (e.target.closest("#btnSalir")) {
      setSesion(null);
      toast("Cerraste sesión. Estás viendo la red como visitante.");
    }
  });

  function abrirIngreso() {
    var html = '<button type="button" class="modal-close" data-cerrar aria-label="Cerrar">✕</button>' +
      '<div class="g-head"><span class="g-dot" aria-hidden="true">G</span><h2 id="modalOrgTitulo">Ingresar con Google</h2></div>' +
      '<p class="g-sub">Elegí una cuenta para continuar a <strong>Mapa de la red · Chicxs del Pueblo</strong>.</p>' +
      '<ul class="g-cuentas">' + window.RED_CUENTAS_DEMO.map(function (c) {
        return '<li><button type="button" data-login="' + esc(c.email) + '"><span class="avatar" aria-hidden="true">' + esc(iniciales(c.nombre)) + "</span>" +
          "<span><strong>" + esc(c.nombre) + "</strong><small>" + esc(c.email) + "</small></span>" +
          '<span class="g-nota">' + esc(c.nota) + "</span></button></li>";
      }).join("") + "</ul>" +
      '<form class="g-otra" data-login-otra novalidate><label class="field"><span class="field-label">Usar otra cuenta</span>' +
      '<input type="email" class="field-control" name="email" placeholder="nombre@ejemplo.com" autocomplete="email"></label>' +
      '<button type="submit" class="btn">Continuar</button></form>' +
      '<p class="g-aviso">Simulación del prototipo: en la versión real se abre la ventana de Google, y es el servidor el que verifica si la cuenta está habilitada.</p>';
    mostrarModal(html);
  }

  function intentarIngreso(email) {
    email = String(email || "").trim().toLowerCase();
    if (!emailValido(email)) { toast("Escribí un mail válido."); return; }
    var u = usuarioPorEmail(email);
    if (u && (u.rol === "coord" || orgById(u.orgId))) {
      modal.close();
      setSesion({ email: u.email, nombre: u.nombre, rol: u.rol, orgId: u.orgId || null });
      toast(u.rol === "coord" ? "Entraste como coordinación de la red." : "Entraste como " + miOrg().nombre + ".");
      return;
    }
    emailRechazado = email;
    mostrarModal('<button type="button" class="modal-close" data-cerrar aria-label="Cerrar">✕</button>' +
      '<div class="rechazo"><div class="big" aria-hidden="true">🔒</div>' +
      '<h2 id="modalOrgTitulo">Tu cuenta no está habilitada</h2>' +
      "<p><strong>" + esc(email) + "</strong> no figura entre las cuentas de la red. Si sos parte de lxs Chicxs del Pueblo, pedile acceso a la coordinación.</p>" +
      '<div class="det-actions"><button type="button" class="btn btn-primary" data-ir-acceso>Solicitar acceso</button>' +
      '<button type="button" class="btn" data-cerrar>Seguir como visitante</button></div></div>');
  }

  // lo que se recuerda al pasar a Historia (y al volver)
  function datosSesion() {
    if (!sesion) return null;
    var o = miOrg();
    return { email: sesion.email, nombre: sesion.nombre, rol: sesion.rol, orgId: sesion.orgId, orgNombre: o ? o.nombre : "" };
  }

  function setSesion(s) {
    sesion = s;
    rol = s ? s.rol : "visitante";
    window.CDPSesion.guardar(datosSesion());
    aplicarRol();
  }

  // al entrar desde Historia con una sesión abierta, se retoma (si la cuenta sigue habilitada)
  function retomarSesion() {
    var g = window.CDPSesion.leer();
    if (!g) return;
    var u = usuarioPorEmail(g.email);
    if (u && (u.rol === "coord" || orgById(u.orgId))) setSesion({ email: u.email, nombre: u.nombre, rol: u.rol, orgId: u.orgId || null });
    else window.CDPSesion.guardar(null);
  }

  function aplicarRol() {
    $("tab-ficha").hidden = rol !== "org";
    $("tab-acceso").hidden = rol !== "visitante";
    $("tab-coord").hidden = rol !== "coord";
    var puedePublicar = rol === "org" || rol === "coord";
    $("publicarBloqueado").hidden = puedePublicar;
    $("formAviso").hidden = !puedePublicar;
    if (rol === "coord") {
      $("publicarBloqueado").innerHTML = "La coordinación puede publicar convocatorias generales para toda la red.";
    } else if (rol === "org") {
      $("publicarBloqueado").innerHTML = "Solo las organizaciones y la coordinación de la red pueden publicar.";
    } else {
      $("publicarBloqueado").innerHTML = "Solo las organizaciones y la coordinación de la red pueden publicar. Si sos parte de una, tocá <strong>“Ingresar”</strong> arriba a la derecha con tu cuenta habilitada.";
    }
    renderSesion();
    if (rol === "org") cargarFicha();
    else limpiarPinAviso();
    construirMarcadores();
    aplicarFiltros();
    renderAvisos();
    renderCoordinacion();
    var boton = document.querySelector('.nav-vista[data-vista="' + vista + '"]');
    if (!boton || boton.hidden) mostrarVista("mapa");
    else if (vista === "ficha") initMapaFicha();
    else if (vista === "agenda") initMapaAviso();
  }

  /* ---------------- estadísticas ---------------- */
  function renderStats() {
    var provs = {};
    var chicos = 0;
    orgs.forEach(function (o) { provs[o.provincia] = 1; chicos += (+(o.participantes || {}).ninxs || 0) + (+(o.participantes || {}).jovenes || 0); });
    $("statOrgs").textContent = orgs.length;
    $("statProv").textContent = Object.keys(provs).length;
    $("statChicos").textContent = chicos.toLocaleString("es-AR");
    $("statAvisos").textContent = avisos.length;
    $("cuentaAvisos").textContent = avisos.length;
    window.CDPSesion.guardarCuentaAvisos(avisos.length);
    $("cuentaPendientes").textContent = solicitudes.length || "";
    $("cuentaPedidos").textContent = solicitudes.length || "";
  }

  /* ---------------- filtros ---------------- */
  function initFiltros() {
    var selProv = $("fProvincia");
    window.RED_PROVINCIAS.forEach(function (p) {
      selProv.insertAdjacentHTML("beforeend", '<option value="' + esc(p) + '">' + esc(p) + "</option>");
    });

    var box = $("fTipos");
    Object.keys(TIPOS).forEach(function (k) {
      box.insertAdjacentHTML("beforeend",
        '<button type="button" class="pill" aria-pressed="false" data-tipo="' + k + '">' +
        '<span aria-hidden="true">' + TIPOS[k].icono + "</span>" + esc(TIPOS[k].label) + "</button>");
    });
    box.addEventListener("click", function (e) {
      var b = e.target.closest("[data-tipo]");
      if (!b) return;
      var k = b.getAttribute("data-tipo");
      if (filtro.tipos[k]) delete filtro.tipos[k]; else filtro.tipos[k] = true;
      b.setAttribute("aria-pressed", filtro.tipos[k] ? "true" : "false");
      aplicarFiltros();
    });
    $("fBuscar").addEventListener("input", function () { filtro.q = this.value; aplicarFiltros(); });
    selProv.addEventListener("change", function () { filtro.prov = this.value; aplicarFiltros(true); });
    $("btnLimpiar").addEventListener("click", function () {
      filtro = { q: "", prov: "", tipos: {} };
      $("fBuscar").value = ""; selProv.value = "";
      box.querySelectorAll("[data-tipo]").forEach(function (b) { b.setAttribute("aria-pressed", "false"); });
      aplicarFiltros(true);
    });
  }

  function coincide(o) {
    if (filtro.prov && o.provincia !== filtro.prov) return false;
    var tiposOn = Object.keys(filtro.tipos);
    if (tiposOn.length && !(o.tipos || []).some(function (k) { return filtro.tipos[k]; })) return false;
    if (filtro.q) {
      var blob = norm([o.nombre, o.localidad, o.provincia, o.descripcion, rol === "coord" ? o.referente : "", tipoLabel(o),
        (o.actividades || []).map(function (k) { return ACTIVIDADES[k]; }).join(" "), o.actividadesOtras || ""].join(" "));
      var palabras = norm(filtro.q).split(/\s+/).filter(Boolean);
      for (var i = 0; i < palabras.length; i++) if (blob.indexOf(palabras[i]) === -1) return false;
    }
    return true;
  }

  function hayFiltros() {
    return !!(filtro.q || filtro.prov || Object.keys(filtro.tipos).length);
  }

  function aplicarFiltros(reencuadrar) {
    var visibles = orgs.filter(coincide).sort(function (a, b) { return a.nombre.localeCompare(b.nombre, "es"); });
    renderLista(visibles);
    actualizarMarcadores(visibles, reencuadrar);
    $("btnLimpiar").hidden = !hayFiltros();
  }

  /* ---------------- listado ---------------- */
  function renderLista(lista) {
    $("listCount").textContent = plural(lista.length, "organización", "organizaciones");
    var ul = $("orgList");
    if (!lista.length) {
      ul.innerHTML = '<li class="vacio">No encontramos organizaciones con esos filtros.</li>';
      return;
    }
    ul.innerHTML = lista.map(function (o) {
      return '<li class="org-card' + (o.id === seleccionId ? " is-selected" : "") + '" data-id="' + o.id + '">' +
        '<div class="org-icon" aria-hidden="true">' + tipoIcono(o) + "</div>" +
        '<h3><button type="button" data-ver="' + o.id + '">' + esc(o.nombre) + "</button></h3>" +
        '<div class="org-meta">' + esc(tipoLabel(o)) + " · " + esc(o.localidad) + ", " + esc(o.provincia) + marcaOrigen(o) + "</div>" +
        (o.descripcion ? '<p class="org-desc">' + esc(o.descripcion) + marcaInventado(o, "descripcion") + "</p>" : "") +
        '<div class="org-actions">' +
        '<button type="button" class="btn btn-sm btn-primary" data-ver="' + o.id + '" aria-label="Ver ficha de ' + esc(o.nombre) + '">Ver ficha</button>' +
        '<button type="button" class="btn btn-sm" data-en-mapa-lista="' + o.id + '" aria-label="Ver ' + esc(o.nombre) + ' en el mapa">📍 En el mapa</button>' +
        "</div>" +
        "</li>";
    }).join("");
  }

  $("orgList").addEventListener("click", function (e) {
    var ver = e.target.closest("[data-ver]");
    if (ver) { abrirFicha(ver.getAttribute("data-ver")); return; }
    var card = e.target.closest(".org-card");
    if (card) seleccionar(card.getAttribute("data-id"), { desdeLista: true });
  });

  /* ---------------- mapa principal ---------------- */
  var mapa = null;
  var cluster = null;
  var zonas = null;
  var areaSel = null;   // área de la localidad de la casa elegida
  var marcadores = {};
  // Mapa base Argenmap del Instituto Geográfico Nacional: gratuito, sin API key y con la
  // toponimia oficial argentina (p. ej. "Islas Malvinas"). Es un servicio TMS: {-y} invierte la fila.
  var TILE_URL = "https://wms.ign.gob.ar/geoserver/gwc/service/tms/1.0.0/capabaseargenmap@EPSG%3A3857@png/{z}/{x}/{-y}.png";
  var TILE_ATTR = '<a href="https://www.ign.gob.ar/" target="_blank" rel="noopener">Instituto Geográfico Nacional</a> + <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

  function iconoPin(o, sel) {
    return L.divIcon({
      className: "",
      html: '<div class="pin' + (sel ? " is-selected" : "") + '"><span>' + tipoIcono(o) + "</span></div>",
      iconSize: [34, 34], iconAnchor: [17, 34], popupAnchor: [0, -32],
    });
  }

  function popupHtml(o) {
    return '<p class="popup-title">' + esc(o.nombre) + "</p>" +
      '<p class="popup-meta">' + esc(tipoLabel(o)) + " · " + esc(o.localidad) + marcaOrigen(o) + "</p>" +
      '<button type="button" class="btn btn-sm btn-primary" data-ver="' + o.id + '">Ver ficha</button>';
  }

  function initMapa() {
    if (typeof L === "undefined") {
      $("mapa").innerHTML = '<p class="vacio" style="margin:1rem">No se pudo cargar el mapa.</p>';
      return;
    }
    mapa = L.map("mapa", { zoomControl: true, scrollWheelZoom: true, minZoom: 3 });
    L.tileLayer(TILE_URL, { attribution: TILE_ATTR, minZoom: 3, maxZoom: 18 }).addTo(mapa);
    mapa.setView([-35.5, -63.5], 4);
    zonas = L.layerGroup().addTo(mapa);
    areaSel = L.layerGroup().addTo(mapa);
    cluster = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 45,
      disableClusteringAtZoom: 11,
      iconCreateFunction: function (c) {
        var n = c.getChildCount();
        var s = n < 10 ? 36 : 44;
        return L.divIcon({ className: "", html: '<div class="cluster" style="width:' + s + "px;height:" + s + 'px">' + n + "</div>", iconSize: [s, s] });
      },
    });
    mapa.addLayer(cluster);

    // Easter egg: un punto propio sobre las Islas Malvinas, fuera del listado, los filtros y los grupos
    L.marker([-51.75, -59.2], {
      icon: L.divIcon({ className: "", html: '<div class="pin-malvinas"><span></span></div>', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] }),
      title: "Islas Malvinas", alt: "Islas Malvinas", keyboard: true, zIndexOffset: -100,
    }).bindPopup('<p class="popup-malvinas">Las Malvinas son argentinas</p>').addTo(mapa);
    $("mapa").addEventListener("click", function (e) {
      var b = e.target.closest("[data-ver]");
      if (b) abrirFicha(b.getAttribute("data-ver"));
    });
  }

  function construirMarcadores() {
    if (!mapa) return;
    marcadores = {};
    orgs.forEach(function (o) {
      var pv = posVisible(o);
      var m = L.marker([pv.lat, pv.lng], { icon: iconoPin(o, o.id === seleccionId), title: o.nombre, alt: o.nombre, keyboard: true });
      m.bindPopup(popupHtml(o));
      m.on("click", function () { seleccionar(o.id, { desdeMapa: true }); });
      marcadores[o.id] = m;
    });
  }

  // ya no se muestran direcciones exactas a nadie: cada casa aparece en la zona de su localidad
  function veExacta() { return false; }
  // si no puede verla, el punto se corre al centro de su localidad (con un pequeño desplazamiento propio)
  function posVisible(o) {
    if (veExacta(o)) return { lat: o.lat, lng: o.lng };
    // si la localidad no está en la lista, se redondea el punto para no revelar dónde está la casa
    var loc = centroLocalidad(o.provincia, o.localidad) || { lat: Math.round(o.lat * 50) / 50, lng: Math.round(o.lng * 50) / 50 };
    var h = 0;
    String(o.id).split("").forEach(function (c) { h = (h * 31 + c.charCodeAt(0)) % 997; });
    return { lat: +(loc.lat + Math.sin(h) * 0.012).toFixed(5), lng: +(loc.lng + Math.cos(h) * 0.015).toFixed(5) };
  }

  function actualizarMarcadores(visibles, reencuadrar) {
    if (!mapa) return;
    cluster.clearLayers();
    zonas.clearLayers();
    cluster.addLayers(visibles.map(function (o) { return marcadores[o.id]; }).filter(Boolean));
    visibles.forEach(function (o) {
      if (!veExacta(o)) {
        var p = posVisible(o);
        L.circle([p.lat, p.lng], { radius: 1500, color: "#13739F", weight: 1.5, dashArray: "4 4", fillColor: "#63C2EB", fillOpacity: .18, interactive: false }).addTo(zonas);
      }
    });
    if (reencuadrar) encuadrar(visibles);
  }

  function encuadrar(lista) {
    if (!mapa || !lista.length) return;
    var b = L.latLngBounds(lista.map(function (o) { var p = posVisible(o); return [p.lat, p.lng]; }));
    mapa.fitBounds(b.pad(0.15), { maxZoom: 11 });
  }

  function seleccionar(id, opts) {
    opts = opts || {};
    var anterior = seleccionId;
    seleccionId = id;
    var o = orgById(id);
    if (!o) return;
    [anterior, id].forEach(function (x) {
      var ox = orgById(x);
      if (ox && marcadores[x]) marcadores[x].setIcon(iconoPin(ox, x === id));
    });
    document.querySelectorAll(".org-card").forEach(function (c) {
      c.classList.toggle("is-selected", c.getAttribute("data-id") === id);
    });
    if (areaSel) dibujarArea(mapa, areaSel, o.provincia, o.localidad, centroLocalidad(o.provincia, o.localidad), false);
    if (opts.desdeMapa) {
      var card = document.querySelector('.org-card[data-id="' + id + '"]');
      if (card && window.innerWidth > 980) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } else if (mapa && marcadores[id]) {
      if (window.innerWidth <= 980) $("mapa").scrollIntoView({ block: "center", behavior: "smooth" });
      var pv = posVisible(o);
      mapa.setView([pv.lat, pv.lng], 12);
      cluster.zoomToShowLayer(marcadores[id], function () { marcadores[id].openPopup(); });
    }
  }

  /* ---------------- ficha (modal) ---------------- */
  var modal = $("modalOrg");
  modal.addEventListener("click", function (e) {
    if (e.target === modal) { modal.close(); return; }
    var cerrar = e.target.closest("[data-cerrar]");
    if (cerrar) { modal.close(); return; }
    var ver = e.target.closest("[data-ver]");
    if (ver) { abrirFicha(ver.getAttribute("data-ver")); return; }
    var enMapa = e.target.closest("[data-en-mapa]");
    if (enMapa) {
      modal.close();
      mostrarVista("mapa");
      var id = enMapa.getAttribute("data-en-mapa");
      if (!coincide(orgById(id))) $("btnLimpiar").click();
      seleccionar(id);
      return;
    }
    var contacto = e.target.closest("[data-contacto]");
    if (contacto) { toast("En el prototipo no se abre nada: acá se abriría " + contacto.getAttribute("data-contacto") + "."); return; }
    var enviar = e.target.closest("[data-enviar-ficha]");
    if (enviar) { modal.close(); enviarFicha(); return; }
    var login = e.target.closest("[data-login]");
    if (login) { intentarIngreso(login.getAttribute("data-login")); return; }
    if (e.target.closest("[data-ir-acceso]")) {
      modal.close();
      mostrarVista("acceso");
      $("aEmail").value = emailRechazado;
      $("aNombre").focus();
    }
  });
  modal.addEventListener("submit", function (e) {
    var f = e.target.closest("[data-login-otra]");
    if (!f) return;
    e.preventDefault();
    intentarIngreso(f.elements.email.value);
  });

  /* Link de una red social a partir de lo que cargó la casa: un link, un @usuario o solo el nombre.
     Con un link se usa tal cual; con un usuario se arma la dirección de la red; con un nombre
     (con espacios) se abre una búsqueda, porque no sabemos la dirección exacta. */
  function linkRed(red, valor) {
    var v = String(valor || "").trim();
    if (/^https?:\/\//i.test(v)) return v;
    // parece una dirección: empieza con www., es de una red conocida, o es la web / otra red (sitio.org)
    var dominio = /^(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(v) && !/^@/.test(v);
    var deRed = /(instagram\.com|facebook\.com|fb\.com|fb\.me|youtube\.com|youtu\.be|whatsapp\.com|wa\.me|linktr\.ee|tiktok\.com)/i.test(v);
    if (dominio && (/^www\./i.test(v) || deRed || red === "web" || red === "otra" || red === "waCanal")) return "https://" + v;
    var usuario = v.replace(/^@/, "");
    var esUsuario = /^[\w.\-]+$/.test(usuario);
    if (esUsuario) {
      if (red === "instagram") return "https://www.instagram.com/" + usuario + "/";
      if (red === "facebook") return "https://www.facebook.com/" + usuario;
      if (red === "youtube") return "https://www.youtube.com/@" + usuario;
    }
    if (red === "youtube") return "https://www.youtube.com/results?search_query=" + encodeURIComponent(v);
    return "https://www.google.com/search?q=" + encodeURIComponent(v + " " + (REDES[red] || ""));
  }

  function detalleHtml(o, opts) {
    opts = opts || {};
    var veRed = rol !== "visitante" || opts.preview;   // personas, educadorxs, personería y contacto: solo la red
    var html = '<button type="button" class="modal-close" data-cerrar aria-label="Cerrar">✕</button>';

    // ---- encabezado: quién es, qué tipo de casa y dónde está ----
    html += '<header class="det-hero">';
    if (opts.preview) html += '<span class="preview-flag">Vista previa · así se verá en el mapa</span>';
    html += '<div class="det-head"><div class="org-icon" aria-hidden="true">' + tipoIcono(o) + "</div>" +
      '<div class="det-titulo"><h2 id="modalOrgTitulo">' + esc(o.nombre || "Sin nombre") + "</h2>" +
      '<div class="det-chips"><span class="det-chip">' + esc(tipoLabel(o)) + "</span>" + marcaInventado(o, "tipoOtro") + marcaOrigen(o) + "</div>" +
      '<p class="det-zona"><span aria-hidden="true">📍</span> Zona de <strong>' + esc(o.localidad) + "</strong>, " + esc(o.provincia) +
      (marcaInventado(o, "lat") ? " " + marcaInventado(o, "lat") : "") + "</p></div></div>";
    html += "</header>";

    if (o.descripcion) html += '<p class="det-desc">' + esc(o.descripcion) + marcaInventado(o, "descripcion") + "</p>";

    // ---- en números (solo para la red) ----
    if (veRed) {
      var p = o.participantes || {}, ed = o.educadorxs || {};
      var tiles = [];
      if (totalPersonas(p)) tiles.push(["Personas que participan", "≈ " + totalPersonas(p),
        plural(+p.ninxs || 0, "niñx", "niñxs") + " · " + plural(+p.jovenes || 0, "joven", "jóvenes") + " · " + plural(+p.adultxs || 0, "adultx", "adultxs"), "participantes"]);
      if (+ed.total) tiles.push(["Educadorxs", String(ed.total),
        plural(+ed.mujeres || 0, "mujer", "mujeres") + " · " + plural(+ed.varones || 0, "varón", "varones") + (+ed.otrxs ? " · " + plural(+ed.otrxs, "otrx", "otrxs") : ""), "educadorxs"]);
      if (PERSONERIAS[o.personeria]) tiles.push(["Personería jurídica", PERSONERIAS[o.personeria], o.personeriaDetalle || "", "personeria", true]);
      if (tiles.length) {
        html += '<div class="det-datos">' + tiles.map(function (t) {
          return '<div class="det-dato"><span class="det-dato-tit">' + esc(t[0]) + "</span>" +
            '<span class="det-dato-num' + (t[4] ? " det-dato-num--texto" : "") + '">' + esc(t[1]) + "</span>" +
            (t[2] ? '<span class="det-dato-sub">' + esc(t[2]) + "</span>" : "") + marcaInventado(o, t[3]) + "</div>";
        }).join("") + "</div>";
      }
    }

    // ---- actividades ----
    var acts = (o.actividades || []).map(function (k) { return ACTIVIDADES[k]; }).filter(Boolean);
    if (o.actividadesOtras) acts.push(o.actividadesOtras);
    if (acts.length) {
      html += '<section class="det-sec"><h3>Actividades</h3><div class="det-acts">' + acts.map(function (t) {
        return '<span class="det-act">' + esc(t) + "</span>";
      }).join("") + "</div></section>";
    }

    // ---- convocatorias en la agenda ----
    if (!opts.preview) {
      var suyos = avisos.filter(function (a) { return a.orgId === o.id; });
      if (suyos.length) {
        html += '<section class="det-sec"><h3>Sus convocatorias en la agenda</h3><ul class="matches">' + suyos.map(function (a) {
          return "<li><strong>" + esc(etiquetaClase(a)) + ":</strong> " + esc(a.titulo) + (a.cuando ? " (" + fecha(a.cuando) + ")" : "") + "</li>";
        }).join("") + "</ul></section>";
      }
    }

    // ---- contacto y redes ----
    var verWa = veRed || o.whatsappPublico;
    var filas = [];
    if (verWa) filas.push(["💬", "WhatsApp", esc(o.telefono || "—") + marcaInventado(o, "telefono"),
      opts.preview ? (o.whatsappPublico ? "Lo ve cualquier persona" : "Lo ve solo la red") : ""]);
    if (veRed && o.correo) filas.push(["✉️", "Correo", esc(o.correo) + marcaInventado(o, "correo"), opts.preview ? "Lo ve solo la red" : ""]);
    // se omiten los valores que no son una red ("Tienen, falta el dato", "No", "-")
    var redes = Object.keys(REDES).filter(function (k) {
      var v = norm((o.redes || {})[k]).trim();
      return v && !/falta el dato|^no( tiene[n]?)?$|^-+$|^tienen?$/.test(v);
    });
    html += '<section class="det-sec"><h3>Contacto y redes</h3>';
    if (filas.length) {
      html += '<ul class="det-contacto">' + filas.map(function (f) {
        return '<li><span class="det-contacto-ico" aria-hidden="true">' + f[0] + '</span><span><small>' + f[1] + "</small>" + f[2] +
          (f[3] ? '<em class="det-contacto-nota">' + f[3] + "</em>" : "") + "</span></li>";
      }).join("") + "</ul>";
    }
    if (!veRed) {
      html += '<p class="det-candado"><span aria-hidden="true">🔒</span> ' + (o.whatsappPublico ? "El correo lo ven" : "El WhatsApp y el correo los ven") +
        " solo las organizaciones de la red. Si sos parte de una, tocá <strong>“Ingresar”</strong> con tu cuenta habilitada.</p>";
    }
    if (redes.length) {
      html += '<div class="det-redes">' + redes.map(function (k) {
        return '<a class="det-red" href="' + esc(linkRed(k, o.redes[k])) + '" target="_blank" rel="noopener noreferrer" title="Abrir en otra pestaña">' +
          "<small>" + esc(REDES[k]) + "</small>" + esc(o.redes[k]) + ' <span class="det-red-flecha" aria-hidden="true">↗</span></a>';
      }).join("") + "</div>";
    }
    html += "</section>";

    if (veDatosInternos() || opts.preview) html += bloqueInternoHtml(o);

    // ---- pie: acciones y fecha ----
    html += '<footer class="det-pie"><div class="det-actions">';
    if (opts.preview) {
      html += '<button type="button" class="btn btn-primary" data-enviar-ficha>Guardar y publicar</button>' +
        '<button type="button" class="btn" data-cerrar>Seguir editando</button>';
    } else {
      if (verWa) html += '<button type="button" class="btn btn-primary" data-contacto="WhatsApp">💬 WhatsApp</button>';
      if (rol !== "visitante") html += '<button type="button" class="btn" data-contacto="el correo">✉️ Escribir</button>';
      html += '<button type="button" class="btn" data-en-mapa="' + o.id + '">📍 Ver en el mapa</button>';
    }
    html += '</div><span class="det-fecha">Ficha actualizada el ' + fecha(o.actualizada || HOY) + "</span></footer>";
    return html;
  }

  // datos internos del cuestionario: no se publican, los ve solo la coordinación
  function bloqueInternoHtml(o) {
    function lista(keys, dic, detalle) {
      var t = (keys || []).map(function (k) { return dic[k]; }).filter(Boolean).join(", ");
      if (detalle) t += (t ? ". " : "") + detalle;
      return esc(t || "—");
    }
    function conInfo(v, info) { return esc(v || "—") + (info ? "<br><small>" + esc(info) + "</small>" : ""); }
    return '<div class="det-sec det-coord"><h3>🔒 Solo para la coordinación</h3>' +
      '<p class="card-text"><small>Lo ve solo la coordinación de la red. Ni las otras organizaciones ni los visitantes.</small></p>' +
      '<dl class="det-grid">' +
      "<div><dt>Quien responde</dt><dd>" + esc(o.referente || "—") + (o.referenteRol ? "<br><small>" + esc(o.referenteRol) + marcaInventado(o, "referenteRol") + "</small>" : "") + "</dd></div>" +
      "<div><dt>Espacio físico</dt><dd>" + conInfo(ESPACIOS[o.espacio], o.espacioInfo) + "</dd></div>" +
      "<div><dt>Educadorxs con sueldo</dt><dd>" + conInfo(SUELDOS[o.sueldos], o.sueldosInfo) + "</dd></div>" +
      "<div><dt>Fondos públicos</dt><dd>" + lista(o.fondosPublicos, FONDOS_PUBLICOS, o.fondosPublicosDetalle) + marcaInventado(o, "fondosPublicos") + "</dd></div>" +
      "<div><dt>Financiamiento privado</dt><dd>" + ({ si: "Sí", no: "No" }[o.financiamientoPrivado] || "—") + marcaInventado(o, "fondosPrivados") + "</dd></div>" +
      "</dl></div>";
  }

  function mostrarModal(html) {
    $("modalOrgBody").innerHTML = html;
    if (!modal.open) modal.showModal();
    $("modalOrgBody").scrollTop = 0;
    modal.scrollTop = 0;
    var cerrar = modal.querySelector(".modal-close");
    if (cerrar) cerrar.focus();
  }
  function abrirFicha(id) {
    var o = orgById(id);
    if (o) mostrarModal(detalleHtml(o));
  }

  /* ---------------- agenda ---------------- */
  var HINT_AVISO = "Tocá el mapa para marcar dónde es.";
  var mapaAviso = null;
  var pinAviso = null;
  var avisoPos = null;
  var busquedaDireccion = 0;   // para descartar respuestas de un punto anterior
  var estadoDireccion = "";    // "" | "buscando" | "invalida": lo que se escribió en Dirección marcada
  var HINT_DIRECCION = "Sale del punto del mapa. Si la cambiás, movemos el punto.";

  function etiquetaClase(a) { return CONVOCATORIAS[a.clase] || "Actividad"; }
  function linkGoogleMaps(a) { return "https://www.google.com/maps/search/?api=1&query=" + a.lat + "," + a.lng; }

  function initMapaAviso() {
    if (typeof L === "undefined" || (rol !== "org" && rol !== "coord")) return;
    if (!mapaAviso) {
      mapaAviso = L.map("mapaAviso", { scrollWheelZoom: false });
      L.tileLayer(TILE_URL, { attribution: TILE_ATTR, minZoom: 3, maxZoom: 18 }).addTo(mapaAviso);
      mapaAviso.on("click", function (e) {
        ponerPinAviso(e.latlng.lat, e.latlng.lng);
        buscarDireccion(avisoPos);
      });
    }
    setTimeout(function () {
      mapaAviso.invalidateSize();
      // arranca en la zona de la organización que publica
      var yo = miOrg();
      if (avisoPos) mapaAviso.setView([avisoPos.lat, avisoPos.lng], 13);
      else if (yo) mapaAviso.setView([yo.lat, yo.lng], 12);
      else mapaAviso.setView([-35.5, -63.5], 4);
    }, 0);
  }

  function ponerPinAviso(lat, lng) {
    avisoPos = { lat: +(+lat).toFixed(5), lng: +(+lng).toFixed(5) };
    var icon = iconoPin(miOrg(), true);
    if (!pinAviso) pinAviso = L.marker([avisoPos.lat, avisoPos.lng], { icon: icon, keyboard: false }).addTo(mapaAviso);
    else pinAviso.setLatLng([avisoPos.lat, avisoPos.lng]);
    $("mapaAviso").removeAttribute("aria-invalid");
    $("mapaAvisoHint").textContent = "Punto marcado. Podés tocar de nuevo para corregirlo.";
  }

  function marcarDireccion(estado, hint) {
    estadoDireccion = estado;
    if (estado === "invalida") $("avDireccion").setAttribute("aria-invalid", "true");
    else $("avDireccion").removeAttribute("aria-invalid");
    $("avDireccionHint").textContent = hint || HINT_DIRECCION;
  }

  // "2774, 122 - General José María Paz" + localidad, a partir de la respuesta de OpenStreetMap
  function textoDireccion(d) {
    var a = d.address || {};
    var calle = [a.road, a.house_number].filter(Boolean).join(" ");
    var zona = a.suburb || a.neighbourhood || a.city || a.town || a.village || a.municipality;
    return [calle, zona].filter(Boolean).join(", ") || d.display_name || "";
  }

  // el mapa da las coordenadas; la dirección la busca Nominatim, el servicio público de OpenStreetMap.
  // Se espera un momento para no consultarlo en cada toque seguido.
  function buscarDireccion(pos) {
    var campo = $("avDireccion");
    var turno = ++busquedaDireccion;
    marcarDireccion("");
    campo.value = "";
    campo.placeholder = "Buscando la dirección…";
    setTimeout(function () {
      if (turno !== busquedaDireccion) return;
      fetch("https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&accept-language=es&lat=" + pos.lat + "&lon=" + pos.lng)
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (d) {
          if (turno !== busquedaDireccion) return;
          campo.value = textoDireccion(d);
          campo.placeholder = campo.value ? "" : "No encontramos la dirección: podés escribirla";
        })
        .catch(function () {
          if (turno === busquedaDireccion) campo.placeholder = "No encontramos la dirección: podés escribirla";
        });
    }, 500);
  }

  // al revés: lo que escribieron mueve el punto; si no se encuentra, la dirección es inválida.
  // La búsqueda prefiere la zona del punto actual (o de la organización que publica);
  // la coordinación puede no tener ninguna de las dos, y entonces se busca en todo el país.
  function validarDireccion() {
    var texto = $("avDireccion").value.trim();
    var turno = ++busquedaDireccion;
    if (!texto) { marcarDireccion(""); return; }
    marcarDireccion("buscando", "Buscando esa dirección…");
    var c = avisoPos || miOrg();
    var zona = c ? "&viewbox=" + [c.lng - 1, c.lat + 1, c.lng + 1, c.lat - 1].join(",") : "";
    fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=ar&accept-language=es" +
      zona + "&q=" + encodeURIComponent(texto))
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (lista) {
        if (turno !== busquedaDireccion) return;
        if (!lista.length) {
          marcarDireccion("invalida", "No encontramos esa dirección: revisala o tocá el mapa para marcar el lugar.");
          return;
        }
        ponerPinAviso(lista[0].lat, lista[0].lon);
        mapaAviso.setView([avisoPos.lat, avisoPos.lng], 16);
        marcarDireccion("", "Movimos el punto del mapa a esta dirección.");
      })
      .catch(function () {
        if (turno === busquedaDireccion) marcarDireccion("", "No pudimos comprobar la dirección: fijate que el punto del mapa sea el correcto.");
      });
  }

  function limpiarPinAviso() {
    busquedaDireccion++;
    marcarDireccion("");
    $("avDireccion").placeholder = "Se completa al marcar el mapa";
    avisoPos = null;
    if (pinAviso) { mapaAviso.removeLayer(pinAviso); pinAviso = null; }
    $("mapaAviso").removeAttribute("aria-invalid");
    $("mapaAvisoHint").textContent = HINT_AVISO;
  }

  // quiénes respondieron: lo ve cualquiera, también quien entra como visitante
  function respuestasHtml(a) {
    var quienes = (a.respondieron || []).map(orgById).filter(Boolean);
    if (!quienes.length) return '<p class="aviso-resp aviso-resp--vacio">Todavía ninguna organización respondió.</p>';
    var max = avisosAbiertos[a.id] ? quienes.length : 3;
    var html = quienes.slice(0, max).map(function (o) {
      return '<button type="button" data-ver="' + o.id + '">' + esc(o.nombre) + "</button>";
    }).join(", ");
    if (quienes.length > max) html += ' y <button type="button" class="aviso-mas" data-abrir-resp="' + a.id + '">' + plural(quienes.length - max, "más", "más") + "</button>";
    return '<p class="aviso-resp"><strong>Se suman (' + quienes.length + "):</strong> " + html + "</p>";
  }

  // distancia en km entre dos organizaciones (fórmula del haversine)
  function distanciaKm(a, b) {
    var R = 6371, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function textoDistancia(km) {
    if (km < 1) return "a menos de 1 km";
    return "a " + (km < 10 ? km.toFixed(1).replace(".", ",") : Math.round(km).toLocaleString("es-AR")) + " km";
  }

  function marcarFiltroAviso(f) {
    avisoFiltro = f;
    document.querySelectorAll("[data-av-filtro]").forEach(function (x) {
      x.setAttribute("aria-pressed", x.getAttribute("data-av-filtro") === f ? "true" : "false");
    });
  }

  function renderAvisos() {
    var ul = $("avisosList");
    var esOrg = rol === "org";
    var puedePublicar = rol === "org" || rol === "coord";
    $("avisosFiltros").hidden = !puedePublicar;
    if (!puedePublicar && avisoFiltro === "mias") marcarFiltroAviso("");
    function esPublicacionMia(a) {
      return rol === "coord" ? a.orgId === "coord" : (rol === "org" && a.orgId === sesion.orgId);
    }
    if (puedePublicar) {
      $("cuentaMias").textContent = avisos.filter(esPublicacionMia).length || "";
    }
    var lista = avisos.filter(function (a) { return avisoFiltro !== "mias" || esPublicacionMia(a); });
    function porFecha(a, b) { return a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0; }
    // una organización ve primero las convocatorias de las casas más cercanas (los propios, al final)
    var yo = esOrg ? miOrg() : null;
    var porCercania = yo && avisoFiltro !== "mias" && ordenAvisos === "cerca";
    var dist = {};
    if (yo) avisos.forEach(function (a) { var o = orgById(a.orgId); if (o) dist[a.id] = distanciaKm(yo, posVisible(o)); });
    lista.sort(porCercania ? function (a, b) {
      var pa = a.orgId === yo.id ? 1 : 0, pb = b.orgId === yo.id ? 1 : 0;
      return pa - pb || (dist[a.id] || 0) - (dist[b.id] || 0) || porFecha(a, b);
    } : porFecha);
    $("avisosOrden").hidden = !yo || avisoFiltro === "mias";
    if (yo) {
      $("ordenAvisos").value = ordenAvisos;
      $("avisosOrdenTexto").innerHTML = porCercania
        ? "Ordenadas por cercanía a <strong>" + esc(yo.nombre) + "</strong> (" + esc(yo.localidad) + ")."
        : "Ordenadas por fecha de publicación.";
    }
    if (!lista.length) {
      ul.innerHTML = '<li class="vacio">' + (avisoFiltro === "mias"
        ? "Todavía no publicaron convocatorias. Usá el formulario “Publicar una convocatoria”."
        : "No hay convocatorias por ahora.") + "</li>";
      renderStats();
      return;
    }
    ul.innerHTML = lista.map(function (a) {
      var o = orgById(a.orgId);
      var propio = esPublicacionMia(a);
      var accion;
      if (rol === "coord") {
        accion = '<button type="button" class="btn btn-sm" data-cerrar-aviso="' + a.id + '">Quitar convocatoria</button>';
      } else if (propio) {
        accion = '<button type="button" class="btn btn-sm" data-cerrar-aviso="' + a.id + '">Borrar convocatoria</button>';
      } else {
        var txt = "Nos sumamos";
        if (rol === "visitante") {
          // el visitante ve el botón, pero apagado y con la aclaración
          accion = '<span class="aviso-hint">Solo organizaciones de la red</span>' +
            '<button type="button" class="btn btn-sm btn-bloqueado" aria-disabled="true" data-responder="' + a.id + '">🔒 ' + txt + "</button>";
        } else {
          var hecho = (a.respondieron || []).indexOf(sesion.orgId) !== -1;
          accion = hecho
            ? '<button type="button" class="btn btn-sm aviso-respuesta-unida" data-responder="' + a.id + '" aria-label="Ya avisado. Activar para bajarse de esta convocatoria.">' +
              '<span class="aviso-respuesta-ok">✓ Avisado</span><span class="aviso-respuesta-baja" aria-hidden="true">Bajarse</span></button>'
            : '<button type="button" class="btn btn-sm btn-primary" data-responder="' + a.id + '">' + txt + "</button>";
        }
      }
      return '<li class="aviso aviso--convoca' + (a.nuevo ? " is-new" : "") + '">' +
        '<div class="aviso-top"><span class="aviso-kind">Convocatoria</span><span class="tag tag--neutral">' + esc(etiquetaClase(a)) + "</span>" +
        (propio ? '<span class="tag tag--destacado">Tu convocatoria</span>' : "") +
        (a.inventada ? '<span class="inventado" title="Convocatoria inventada para mostrar la agenda">inventada</span>' : "") +
        (yo && a.orgId !== yo.id && dist[a.id] != null ? '<span class="aviso-dist">📍 ' + textoDistancia(dist[a.id]) + "</span>" : "") +
        '<span class="aviso-fecha">' + fecha(a.fecha) + "</span></div>" +
        "<h3>" + esc(a.titulo) + "</h3>" +
        '<div class="aviso-evento"><span>📅 ' + fecha(a.cuando) + "</span>" +
        (a.direccion ? "<span>📍 " + esc(a.direccion) + "</span>" : "") +
        (a.lat != null ? '<a class="btn btn-sm" href="' + linkGoogleMaps(a) + '" target="_blank" rel="noopener" aria-label="Ver en Google Maps: ' + esc(a.titulo) + ' (se abre en otra pestaña)">🗺️ Ver en Google Maps</a>' : "") +
        "</div>" +
        (a.detalle ? "<p>" + esc(a.detalle) + "</p>" : "") +
        respuestasHtml(a) +
        '<div class="aviso-foot"><span class="aviso-org">' +
        (o ? '<button type="button" data-ver="' + o.id + '">' + esc(o.nombre) + "</button> · " + esc(o.localidad)
          : (a.orgId === "coord" ? '<strong>Coordinación de la red</strong>' : "")) +
        '</span><span class="aviso-actions">' + accion + "</span></div>" +
        "</li>";
    }).join("");
    avisos.forEach(function (a) { delete a.nuevo; });
    renderStats();
  }

  function initAgenda() {
    $("avClase").innerHTML = Object.keys(CONVOCATORIAS).map(function (k) {
      return '<option value="' + k + '">' + esc(CONVOCATORIAS[k]) + "</option>";
    }).join("");
    $("avCuando").min = HOY;
    $("avDireccion").addEventListener("change", validarDireccion);
    $("ordenAvisos").addEventListener("change", function () { ordenAvisos = this.value; renderAvisos(); });
    document.querySelectorAll("[data-av-filtro]").forEach(function (b) {
      b.addEventListener("click", function () {
        marcarFiltroAviso(b.getAttribute("data-av-filtro"));
        renderAvisos();
      });
    });
    $("avisosList").addEventListener("click", function (e) {
      var ver = e.target.closest("[data-ver]");
      if (ver) { abrirFicha(ver.getAttribute("data-ver")); return; }
      var mas = e.target.closest("[data-abrir-resp]");
      if (mas) { avisosAbiertos[mas.getAttribute("data-abrir-resp")] = true; renderAvisos(); return; }
      var cerrar = e.target.closest("[data-cerrar-aviso]");
      if (cerrar) {
        var idc = cerrar.getAttribute("data-cerrar-aviso");
        avisos = avisos.filter(function (a) { return a.id !== idc; });
        renderAvisos();
        toast(rol === "coord" ? "La coordinación quitó la convocatoria de la agenda." : "Cerraste la convocatoria.");
        return;
      }
      var resp = e.target.closest("[data-responder]");
      if (!resp) return;
      if (rol === "visitante") { toast("Solo las organizaciones de la red pueden responder. Si sos parte de una, tocá “Ingresar”."); return; }
      if (rol !== "org") { toast("La coordinación modera la agenda, pero no se suma a las convocatorias."); return; }
      var id = resp.getAttribute("data-responder");
      var a = avisos.filter(function (x) { return x.id === id; })[0];
      if (!a) return;
      var o = orgById(a.orgId);
      var respondieron = a.respondieron || [];
      var seBaja = respondieron.indexOf(sesion.orgId) !== -1;
      a.respondieron = seBaja
        ? respondieron.filter(function (idOrg) { return idOrg !== sesion.orgId; })
        : respondieron.concat(sesion.orgId);
      renderAvisos();
      var quien = miOrg().nombre;
      toast(seBaja
        ? quien + " se bajó de la convocatoria."
        : "Le avisamos a " + (o ? o.nombre : "la organización") + " que " + quien + " se suma.");
    });
    $("formAviso").addEventListener("submit", function (e) {
      e.preventDefault();
      var titulo = $("avTitulo").value.trim();
      var cuando = $("avCuando").value;
      var faltan = [];
      if (!cuando) faltan.push("avCuando");
      if (!avisoPos) faltan.push("mapaAviso");
      if (!titulo) faltan.push("avTitulo");
      if (!avisoPos) $("mapaAvisoHint").textContent = "Falta marcar la ubicación: tocá el mapa.";
      ["avCuando", "mapaAviso", "avTitulo"].forEach(function (id) {
        if (faltan.indexOf(id) !== -1) $(id).setAttribute("aria-invalid", "true"); else $(id).removeAttribute("aria-invalid");
      });
      if (faltan.length) { $(faltan[0]).focus(); return; }
      if (estadoDireccion === "buscando") { toast("Esperá un momento: estamos comprobando la dirección."); return; }
      if (estadoDireccion === "invalida") { $("avDireccion").focus(); return; }
      var aviso = {
        id: "av-" + Date.now(), orgId: rol === "coord" ? "coord" : sesion.orgId, clase: $("avClase").value,
        fecha: HOY, cuando: cuando, lat: avisoPos.lat, lng: avisoPos.lng, direccion: $("avDireccion").value.trim(), titulo: titulo, detalle: $("avDetalle").value.trim(), respondieron: [], nuevo: true,
      };
      avisos.push(aviso);
      this.reset();
      limpiarPinAviso();
      initMapaAviso();
      if (avisoFiltro !== "mias") marcarFiltroAviso("");   // en "Mis publicaciones" la convocatoria nueva ya se ve
      renderAvisos();
      toast("¡Publicada! Las organizaciones de la red ya la pueden ver.");
    });
  }

  /* ---------------- ficha: alta / mi organización ---------------- */
  var mapaFicha = null;
  var areaFicha = null;
  var fichaPos = null;

  function initFormFicha() {
    ["oProvincia", "aProvincia"].forEach(function (id) {
      $(id).innerHTML = '<option value="">Elegí…</option>' + window.RED_PROVINCIAS.map(function (p) {
        return '<option value="' + esc(p) + '">' + esc(p) + "</option>";
      }).join("");
    });
    function opciones(id, dic, vacio) {
      $(id).innerHTML = (vacio ? '<option value="">' + vacio + "</option>" : "") + Object.keys(dic).map(function (k) {
        return '<option value="' + k + '">' + esc(dic[k]) + "</option>";
      }).join("");
    }
    function chips(id, name, dic) {
      $(id).innerHTML = Object.keys(dic).map(function (k) {
        return '<label><input type="checkbox" name="' + name + '" value="' + k + '"><span>' + esc(dic[k]) + "</span></label>";
      }).join("");
    }
    opciones("oPersoneria", PERSONERIAS, "Elegí…");
    opciones("oEspacio", ESPACIOS, "Elegí…");
    opciones("oSueldos", SUELDOS, "Elegí…");
    var etiquetasTipo = {};
    Object.keys(TIPOS).forEach(function (k) { etiquetasTipo[k] = TIPOS[k].icono + " " + TIPOS[k].label; });
    chips("oTipos", "tipos", etiquetasTipo);
    chips("aTipos", "aTipos", etiquetasTipo);
    chips("oActividades", "actividades", ACTIVIDADES);
    chips("oFondosPublicos", "fondosPublicos", FONDOS_PUBLICOS);
    $("oRedes").innerHTML = Object.keys(REDES).map(function (k) {
      return '<label class="field"><span class="field-hint">' + esc(REDES[k]) + '</span><input class="field-control" data-red="' + k + '" maxlength="200" placeholder="' +
        (k === "web" ? "Link: www…" : k === "instagram" ? "@usuario o link" : "Link (o nombre de la página)") + '"></label>';
    }).join("");
    ["oNinxs", "oJovenes", "oAdultxs", "oEducMujeres", "oEducVarones", "oEducOtrxs"].forEach(function (id) { $(id).addEventListener("input", actualizarTotal); });
    $("oTipos").addEventListener("change", mostrarOtros);
    $("oFondosPublicos").addEventListener("change", function () { sincronizarNegativa(this); });
    $("oPersoneria").addEventListener("change", mostrarOtros);
    $("oProvincia").addEventListener("change", function () {
      set("oLocalidad", "");
      fichaPos = null;
      mostrarAreaFicha();
      $("mapaFichaHint").textContent = "Elegí la localidad: el mapa marca su área.";
    });
    $("oLocalidad").addEventListener("change", function () {
      var prov = $("oProvincia").value;
      var oficial = localidadOficial(prov, this.value);
      if (oficial) this.value = oficial[0];
      fichaPos = centroLocalidad(prov, this.value);
      mostrarAreaFicha();
    });
    $("formFicha").addEventListener("submit", function (e) { e.preventDefault(); enviarFicha(); });
    $("btnVistaPrevia").addEventListener("click", function () {
      var d = leerFicha();
      if (!validarFicha(d)) return;
      mostrarModal(detalleHtml(d, { preview: true }));
    });
    $("formFicha").addEventListener("input", function (e) {
      var marcado = e.target.closest("[aria-invalid]");   // en los grupos de chips la marca está en el contenedor
      if (marcado) marcado.removeAttribute("aria-invalid");
    });
  }

  function initMapaFicha() {
    if (typeof L === "undefined") return;
    if (!mapaFicha) {
      // solo una vista: no se arrastra, no se hace zoom ni se marca nada; se acomoda sola a la localidad
      mapaFicha = L.map("mapaFicha", { zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
        touchZoom: false, boxZoom: false, keyboard: false, tap: false });
      L.tileLayer(TILE_URL, { attribution: TILE_ATTR, minZoom: 3, maxZoom: 18 }).addTo(mapaFicha);
      areaFicha = L.layerGroup().addTo(mapaFicha);
    }
    setTimeout(function () {
      mapaFicha.invalidateSize();
      mostrarAreaFicha();
    }, 0);
  }

  // pinta en el mapa de la ficha el área de la localidad elegida y la encuadra
  function mostrarAreaFicha() {
    if (!mapaFicha) return;
    var prov = $("oProvincia").value, loc = $("oLocalidad").value.trim();
    var centro = centroLocalidad(prov, loc);
    if (!loc) {
      areaFicha.clearLayers();
      var p = LOC_AR[prov];
      if (p) mapaFicha.setView(p.c, 6); else mapaFicha.setView([-38.5, -63.5], 4);
      return;
    }
    if (centro) mapaFicha.setView([centro.lat, centro.lng], 12);
    $("mapaFichaHint").textContent = "Buscando el área de " + loc + "…";
    dibujarArea(mapaFicha, areaFicha, prov, loc, centro, true).then(function (r) {
      if ($("oLocalidad").value.trim() !== loc) return;
      if (!fichaPos && r) { var c = r.forma.getBounds().getCenter(); fichaPos = { lat: +c.lat.toFixed(5), lng: +c.lng.toFixed(5) }; }
      $("mapaFichaHint").textContent = !r ? "No encontramos esa localidad. Elegila de la lista."
        : r.exacto && norm(r.nombreOsm) !== norm(loc) && norm(loc).indexOf(norm(r.nombreOsm)) === 0
          ? "En el mapa se va a ver la zona de " + r.nombreOsm + " (OpenStreetMap no separa " + loc + "). No se muestra la dirección."
        : r.exacto ? "En el mapa se va a ver esta zona: la localidad de " + loc + ". No se muestra la dirección."
        : "No encontramos el contorno exacto de " + loc + ": se va a mostrar la zona alrededor de su centro.";
    });
  }

  function set(id, v) { $(id).value = v == null ? "" : v; }
  function totalEducadorxs() {
    return (+$("oEducMujeres").value || 0) + (+$("oEducVarones").value || 0) + (+$("oEducOtrxs").value || 0);
  }
  function actualizarTotal() {
    $("oTotalPersonas").textContent = totalPersonas({ ninxs: $("oNinxs").value, jovenes: $("oJovenes").value, adultxs: $("oAdultxs").value });
    $("oEducTotal").textContent = totalEducadorxs();
  }
  function mostrarOtros() {
    $("oTipoOtroCampo").hidden = marcados($("formFicha"), "tipos").indexOf("otro") === -1;
    var pers = $("oPersoneria").value;
    $("oPersoneriaDetalleCampo").hidden = pers !== "otra" && pers !== "otrasit";
  }
  function marcar(f, name, valores) {
    f.querySelectorAll('input[name="' + name + '"]').forEach(function (c) { c.checked = (valores || []).indexOf(c.value) !== -1; });
  }
  function marcados(f, name) {
    return Array.prototype.map.call(f.querySelectorAll('input[name="' + name + '"]:checked'), function (c) { return c.value; });
  }
  // opción negativa ("No recibimos…"): mientras esté marcada, las demás quedan desmarcadas y apagadas
  function sincronizarNegativa(box) {
    var negativa = box.querySelector('input[value="ninguno"]');
    box.querySelectorAll("input").forEach(function (c) {
      if (c === negativa) return;
      if (negativa.checked) c.checked = false;
      c.disabled = negativa.checked;
    });
  }
  function num(id) { return $(id).value === "" ? "" : Math.max(0, Math.round(+$(id).value)); }

  function cargarFicha() {
    var f = $("formFicha");
    var o = miOrg();
    if (!o) return;
    f.reset();
    f.querySelectorAll("[aria-invalid]").forEach(function (x) { x.removeAttribute("aria-invalid"); });
    $("fichaError").hidden = true;
    $("fichaTitulo").textContent = o.nombre;
    set("oNombre", o.nombre); marcar(f, "tipos", o.tipos); set("oTipoOtro", o.tipoOtro); set("oReferente", o.referente);
    set("oReferenteRol", o.referenteRol); set("oPersoneria", o.personeria); set("oPersoneriaDetalle", o.personeriaDetalle);
    set("oDescripcion", o.descripcion); set("oProvincia", o.provincia); set("oLocalidad", o.localidad);
    set("oTelefono", o.telefono); set("oCorreo", o.correo);
    var p = o.participantes || {}, ed = o.educadorxs || {};
    set("oNinxs", p.ninxs); set("oJovenes", p.jovenes); set("oAdultxs", p.adultxs);
    set("oEducMujeres", ed.mujeres); set("oEducVarones", ed.varones); set("oEducOtrxs", ed.otrxs); actualizarTotal();
    set("oActividadesOtras", o.actividadesOtras);
    marcar(f, "actividades", o.actividades);
    f.querySelectorAll("[data-red]").forEach(function (inp) { inp.value = (o.redes || {})[inp.getAttribute("data-red")] || ""; });
    f.querySelector('input[name="oWaVis"][value="' + (o.whatsappPublico ? "publico" : "red") + '"]').checked = true;
    set("oEspacio", o.espacio); set("oEspacioInfo", o.espacioInfo); set("oSueldos", o.sueldos); set("oSueldosInfo", o.sueldosInfo);
    marcar(f, "fondosPublicos", o.fondosPublicos); set("oFondosPublicosDetalle", o.fondosPublicosDetalle);
    f.querySelectorAll('input[name="oPrivado"]').forEach(function (r) { r.checked = r.value === o.financiamientoPrivado; });
    sincronizarNegativa($("oFondosPublicos"));
    mostrarOtros();
    fichaPos = centroLocalidad(o.provincia, o.localidad) || { lat: o.lat, lng: o.lng };
    var inventados = (o.inventados || []).map(function (k) { return CAMPOS_LABEL[k]; }).filter(Boolean);
    $("fichaInventados").hidden = !inventados.length && !o.ficticia;
    $("fichaInventados").textContent = o.ficticia ? "Esta es una organización ficticia, de ejemplo: todos sus datos son inventados."
      : "Estos datos son inventados porque no estaban en la encuesta: " + inventados.join(", ") + ". Al corregirlos dejan de estar marcados.";
    var estado = $("fichaEstado");
    estado.hidden = false;
    estado.innerHTML = "✅ Tu ficha está <strong>publicada</strong> en el mapa. Última actualización: " + fecha(o.actualizada) +
      ". Estás editando con <strong>" + esc(sesion.email) + "</strong>.";
    mostrarAreaFicha();
  }

  function leerFicha() {
    var f = $("formFicha");
    var loc = $("oLocalidad").value.trim();
    var base = miOrg() || {};
    var pos = fichaPos || { lat: null, lng: null };
    return {
      id: base.id || null,
      nombre: $("oNombre").value.trim(),
      tipos: marcados(f, "tipos"),
      tipoOtro: marcados(f, "tipos").indexOf("otro") !== -1 ? $("oTipoOtro").value.trim() : "",
      personeria: $("oPersoneria").value,
      personeriaDetalle: $("oPersoneriaDetalleCampo").hidden ? "" : $("oPersoneriaDetalle").value.trim(),
      referente: $("oReferente").value.trim(),
      referenteRol: $("oReferenteRol").value.trim(),
      descripcion: $("oDescripcion").value.trim(),
      actividades: marcados(f, "actividades"),
      actividadesOtras: $("oActividadesOtras").value.trim(),
      participantes: { ninxs: num("oNinxs"), jovenes: num("oJovenes"), adultxs: num("oAdultxs") },
      educadorxs: { total: totalEducadorxs() || "", mujeres: num("oEducMujeres"), varones: num("oEducVarones"), otrxs: num("oEducOtrxs") },
      localidad: loc,
      provincia: $("oProvincia").value,
      direccion: "", ubicacionPublica: "zona", ubicacionRed: "zona",
      lat: pos.lat, lng: pos.lng,
      telefono: $("oTelefono").value.trim(),
      correo: $("oCorreo").value.trim(),
      whatsappPublico: f.querySelector('input[name="oWaVis"]:checked').value === "publico",
      redes: Array.prototype.reduce.call(f.querySelectorAll("[data-red]"), function (acc, inp) {
        acc[inp.getAttribute("data-red")] = inp.value.trim(); return acc;
      }, {}),
      espacio: $("oEspacio").value, espacioInfo: $("oEspacioInfo").value.trim(),
      sueldos: $("oSueldos").value, sueldosInfo: $("oSueldosInfo").value.trim(),
      fondosPublicos: marcados(f, "fondosPublicos"), fondosPublicosDetalle: $("oFondosPublicosDetalle").value.trim(),
      financiamientoPrivado: (f.querySelector('input[name="oPrivado"]:checked') || {}).value || "",
      actualizada: HOY,
    };
  }

  function validarFicha(d) {
    var faltan = [];
    [["oNombre", d.nombre], ["oTipos", d.tipos.length], ["oReferente", d.referente],
      ["oProvincia", d.provincia], ["oLocalidad", d.localidad && d.lat != null], ["oTelefono", d.telefono]].concat(d.tipos.indexOf("otro") !== -1 ? [["oTipoOtro", d.tipoOtro]] : []).forEach(function (p) {
      if (!p[1]) { $(p[0]).setAttribute("aria-invalid", "true"); faltan.push(p[0]); }
      else $(p[0]).removeAttribute("aria-invalid");
    });
    var err = $("fichaError");
    if (faltan.length) {
      err.textContent = faltan.length === 1 && faltan[0] === "oLocalidad" && d.localidad
        ? "No encontramos esa localidad: elegila de la lista."
        : "Completá los campos marcados con * (" + faltan.length + " sin completar).";
      err.hidden = false;
      $(faltan[0]).focus();
      return false;
    }
    err.hidden = true;
    return true;
  }

  function enviarFicha() {
    var o = miOrg();
    if (rol !== "org" || !o) return;
    var d = leerFicha();
    if (!validarFicha(d)) return;
    var cambios = diferencias(o, d);
    if (!cambios.length) { toast("No hay cambios para guardar."); return; }
    o.inventados = (o.inventados || []).filter(function (k) { return cambios.indexOf(k) === -1; });
    Object.keys(d).forEach(function (k) { if (k !== "id") o[k] = d[k]; });
    o.actualizada = HOY;
    construirMarcadores();
    aplicarFiltros();
    renderStats();
    window.CDPSesion.guardar(datosSesion());
    renderSesion();
    cargarFicha();
    window.scrollTo(0, 0);
    toast("¡Listo! Los cambios ya se ven en el mapa.");
  }

  function diferencias(a, b) {
    return Object.keys(CAMPOS_LABEL).filter(function (k) {
      if (k === "lat") return Math.abs((a.lat || 0) - (b.lat || 0)) > 1e-5 || Math.abs((a.lng || 0) - (b.lng || 0)) > 1e-5;
      var x = a[k], y = b[k];
      if (Array.isArray(x) || Array.isArray(y)) return (x || []).slice().sort().join() !== (y || []).slice().sort().join();
      if ((x && typeof x === "object") || (y && typeof y === "object")) {
        var ks = Object.keys(Object.assign({}, x, y));
        return ks.some(function (q) { return String((x || {})[q] == null ? "" : x[q]) !== String((y || {})[q] == null ? "" : y[q]); });
      }
      return String(x == null ? "" : x) !== String(y == null ? "" : y);
    });
  }

  /* ---------------- solicitar acceso (visitantes) ---------------- */
  function initAcceso() {
    $("aProvincia").addEventListener("change", function () { set("aLocalidad", ""); });
    $("formAcceso").addEventListener("input", function (e) {
      var marcado = e.target.closest("[aria-invalid]");   // en los grupos de chips la marca está en el contenedor
      if (marcado) marcado.removeAttribute("aria-invalid");
    });
    $("formAcceso").addEventListener("submit", function (e) {
      e.preventDefault();
      var d = {
        nombre: $("aNombre").value.trim(), tipos: marcados(this, "aTipos"), provincia: $("aProvincia").value, localidad: $("aLocalidad").value.trim(),
        referente: $("aReferente").value.trim(), email: $("aEmail").value.trim().toLowerCase(),
        mensaje: $("aMensaje").value.trim(),
      };
      var oficial = localidadOficial(d.provincia, d.localidad);
      if (oficial) d.localidad = oficial[0];
      var faltan = [];
      [["aNombre", d.nombre], ["aTipos", d.tipos.length], ["aProvincia", d.provincia], ["aLocalidad", d.localidad], ["aReferente", d.referente],
        ["aEmail", emailValido(d.email)]].forEach(function (p) {
        if (!p[1]) { $(p[0]).setAttribute("aria-invalid", "true"); faltan.push(p[0]); }
        else $(p[0]).removeAttribute("aria-invalid");
      });
      var err = $("accesoError");
      if (faltan.length) {
        err.textContent = "Completá los campos marcados con * (revisá también que el mail sea válido).";
        err.hidden = false;
        $(faltan[0]).focus();
        return;
      }
      err.hidden = true;
      if (usuarioPorEmail(d.email)) {
        err.textContent = "Ese mail ya está habilitado: tocá “Ingresar” arriba a la derecha.";
        err.hidden = false;
        return;
      }
      solicitudes.push({
        id: "sol-" + Date.now(), email: d.email, mensaje: d.mensaje, fecha: HOY,
        datos: { nombre: d.nombre, tipos: d.tipos, localidad: d.localidad, provincia: d.provincia,
          referente: d.referente, descripcion: "" },
      });
      ultimoPedido = d.nombre;
      this.reset();
      var estado = $("accesoEstado");
      estado.hidden = false;
      estado.innerHTML = "📨 Recibimos el pedido de <strong>" + esc(ultimoPedido) + "</strong>. Cuando la coordinación lo apruebe, vas a poder ingresar con <strong>" + esc(d.email) + "</strong>.";
      renderCoordinacion();
      toast("¡Gracias! La coordinación va a revisar tu pedido.");
    });
  }

  /* ---------------- coordinación ---------------- */
  function renderCoordinacion() {
    renderSolicitudes();
    renderCuentas();
    renderStats();
  }

  function renderSolicitudes() {
    var ul = $("solicitudesList");
    $("solicitudesVacio").hidden = solicitudes.length > 0;
    ul.innerHTML = solicitudes.map(function (s) {
      var d = s.datos;
      return '<li class="card solicitud">' +
        '<div class="org-tags" style="margin:0"><span class="tag tag--destacado">Pedido de acceso</span><span class="tag tag--neutral">' + fecha(s.fecha) + "</span></div>" +
        "<h3>" + tipoIcono(d) + " " + esc(d.nombre) + marcaOrigen(d) + "</h3>" +
        '<p class="org-meta">' + esc(tipoLabel(d)) + " · " + esc(d.localidad) + ", " + esc(d.provincia) + " · Referente: " + esc(d.referente) + "</p>" +
        '<p class="pedido-mail">Cuenta a habilitar: <strong>' + esc(s.email) + "</strong></p>" +
        (s.mensaje ? "<blockquote>" + esc(s.mensaje) + "</blockquote>" : "") +
        '<div class="solicitud-actions">' +
        '<button type="button" class="btn btn-sm btn-primary" data-aprobar="' + s.id + '">Aprobar y habilitar</button>' +
        '<button type="button" class="btn btn-sm" data-rechazar="' + s.id + '">Rechazar</button>' +
        "</div></li>";
    }).join("");
  }

  function renderCuentas() {
    var q = norm($("cuentasBuscar").value);
    var lista = orgs.slice().sort(function (a, b) { return a.nombre.localeCompare(b.nombre, "es"); });
    $("cuentasBody").innerHTML = lista.map(function (o) {
      var mails = usuarios.filter(function (u) { return u.rol === "org" && u.orgId === o.id; });
      if (q && norm(o.nombre + " " + o.localidad + " " + mails.map(function (u) { return u.email; }).join(" ")).indexOf(q) === -1) return "";
      return "<tr><td><strong>" + esc(o.nombre) + '</strong><span class="org-meta">' + esc(o.localidad) + ", " + esc(o.provincia) + "</span></td>" +
        '<td><div class="mails">' +
        (mails.length ? mails.map(function (u) {
          return '<span class="mail">' + esc(u.email) + '<button type="button" data-quitar-mail="' + esc(u.email) + '" aria-label="Quitar ' + esc(u.email) + '">✕</button></span>';
        }).join("") : '<span class="sin-cuentas">Sin cuentas: nadie puede editarla</span>') +
        '<form class="mail-add" data-agregar-mail="' + o.id + '" novalidate><input type="email" name="email" placeholder="Agregar mail…" aria-label="Agregar mail a ' + esc(o.nombre) + '">' +
        '<button type="submit" class="btn btn-sm">Agregar</button></form></div></td>' +
        '<td><button type="button" class="btn btn-sm" data-baja="' + o.id + '">Quitar del mapa</button></td></tr>';
    }).join("") || '<tr><td colspan="3" class="vacio">No hay organizaciones que coincidan.</td></tr>';
    $("cuentasCoord").innerHTML = usuarios.filter(function (u) { return u.rol === "coord"; }).map(function (u) {
      return '<span class="mail mail--solo">' + esc(u.email) + "</span>";
    }).join("");
  }

  $("cuentasBuscar").addEventListener("input", renderCuentas);

  $("solicitudesList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-aprobar],[data-rechazar]");
    if (!b) return;
    var id = b.getAttribute("data-aprobar") || b.getAttribute("data-rechazar");
    var s = solicitudes.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    solicitudes = solicitudes.filter(function (x) { return x !== s; });
    if (b.hasAttribute("data-aprobar")) {
      var d = s.datos;
      var c = LOC_AR[d.provincia] ? LOC_AR[d.provincia].c : [-35.5, -63.5];
      var loc = centroLocalidad(d.provincia, d.localidad) || { lat: c[0], lng: c[1] };
      nOrg += 1;
      var nueva = Object.assign({
        direccion: "", telefono: "",
        tipoOtro: "", personeria: "", personeriaDetalle: "", referenteRol: "", actividades: [], actividadesOtras: "",
        participantes: { ninxs: "", jovenes: "", adultxs: "" }, whatsappPublico: false,
        educadorxs: { total: "", mujeres: "", varones: "", otrxs: "" },
        redes: { facebook: "", instagram: "", waCanal: "", youtube: "", web: "", otra: "" },
        espacio: "", espacioInfo: "", sueldos: "", sueldosInfo: "",
        fondosPublicos: [], fondosPublicosDetalle: "", financiamientoPrivado: "",
        lat: +(loc.lat + Math.sin(nOrg) * 0.015).toFixed(5), lng: +(loc.lng + Math.cos(nOrg) * 0.02).toFixed(5),
        ubicacionPublica: "zona", ubicacionRed: "zona",
      }, clone(d), { id: "org-" + nOrg, estado: "aprobada", actualizada: HOY, correo: d.correo || s.email });
      if (!nueva.descripcion) nueva.descripcion = "Ficha en preparación: la organización todavía no completó su información.";
      orgs.push(nueva);
      if (!usuarioPorEmail(s.email)) usuarios.push({ email: s.email, nombre: d.referente, rol: "org", orgId: nueva.id });
      construirMarcadores();
      aplicarFiltros();
      toast("Aprobada: " + nueva.nombre + " ya está en el mapa y " + s.email + " puede ingresar.");
    } else {
      toast("Pedido rechazado. Se le avisará a " + s.email + " por correo.");
    }
    renderCoordinacion();
  });

  $("cuentasBody").addEventListener("click", function (e) {
    var quitar = e.target.closest("[data-quitar-mail]");
    if (quitar) {
      var email = quitar.getAttribute("data-quitar-mail");
      usuarios = usuarios.filter(function (u) { return u.email !== email; });
      renderCuentas();
      toast(email + " ya no puede ingresar como organización.");
      return;
    }
    var baja = e.target.closest("[data-baja]");
    if (baja) {
      var o = orgById(baja.getAttribute("data-baja"));
      if (!o || !window.confirm("¿Quitar “" + o.nombre + "” del mapa? También se desactivan sus cuentas y sus convocatorias.")) return;
      orgs = orgs.filter(function (x) { return x !== o; });
      usuarios = usuarios.filter(function (u) { return u.orgId !== o.id; });
      avisos = avisos.filter(function (a) { return a.orgId !== o.id; });
      if (seleccionId === o.id) seleccionId = null;
      construirMarcadores();
      aplicarFiltros();
      renderAvisos();
      renderCoordinacion();
      toast(o.nombre + " se quitó del mapa.");
    }
  });

  $("cuentasBody").addEventListener("submit", function (e) {
    var f = e.target.closest("[data-agregar-mail]");
    if (!f) return;
    e.preventDefault();
    var email = f.elements.email.value.trim().toLowerCase();
    if (!emailValido(email)) { toast("Escribí un mail válido."); f.elements.email.focus(); return; }
    var ya = usuarioPorEmail(email);
    if (ya) {
      toast(ya.rol === "coord" ? "Ese mail es de la coordinación." : "Ese mail ya está habilitado para " + (orgById(ya.orgId) || { nombre: "otra organización" }).nombre + ".");
      return;
    }
    var o = orgById(f.getAttribute("data-agregar-mail"));
    usuarios.push({ email: email, nombre: o.referente || o.nombre, rol: "org", orgId: o.id });
    renderCuentas();
    toast(email + " ahora puede ingresar como " + o.nombre + ".");
  });

  /* ---------------- arranque ---------------- */
  initFiltros();
  initAgenda();
  initFormFicha();
  initAcceso();
  initMapa();
  construirMarcadores();
  aplicarFiltros(true);
  aplicarRol();
  renderStats();
  retomarSesion();
  var inicial = location.hash.replace("#", "");
  mostrarVista(VISTAS.indexOf(inicial) !== -1 ? inicial : "mapa", true);
  if (inicial === "ingresar") {
    history.replaceState(null, "", location.pathname);
    if (!sesion) abrirIngreso();
  }
})();
