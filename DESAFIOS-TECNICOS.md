# Desafíos técnicos: ingeniería inversa y resolución

Este documento detalla, para **ambos portales**, los desafíos técnicos que se
enfrentaron al construir el scraper, **cómo se descubrieron**, las **técnicas de
scraping** aplicadas, las **alternativas** que se consideraron y **por qué** se
eligió cada enfoque.

El objetivo es doble: dejar constancia del rigor de ingeniería (descubrimiento +
resolución) y servir como material de estudio.

> **Contexto de la regla del desafío:** está prohibido usar automatización de
> navegador (Puppeteer, Playwright, Selenium). Todo debe resolverse con
> peticiones HTTP (`axios`) + parsing (`cheerio`). Esta restricción es la que
> vuelve interesante el problema: ambos portales son aplicaciones **JSF**
> (JavaServer Faces) que asumen un navegador con JavaScript, y hubo que
> reproducir "a mano" lo que ese JavaScript hace.

---

## Índice

1. [Marco conceptual: por qué JSF es difícil de scrapear sin navegador](#1-marco-conceptual)
2. [Arquitectura de la solución y por qué](#2-arquitectura-de-la-solución)
3. [Portal OEFA (PrimeFaces) — el más sencillo](#3-portal-oefa-primefaces)
4. [Portal Poder Judicial (RichFaces) — el difícil](#4-portal-poder-judicial-richfaces)
5. [Desafíos transversales](#5-desafíos-transversales)
6. [Técnicas de descubrimiento usadas](#6-técnicas-de-descubrimiento)
7. [Glosario para la entrevista](#7-glosario)

---

## 1. Marco conceptual

### ¿Qué es JSF y por qué complica el scraping?

**JSF (JavaServer Faces)** es un framework de UI del lado servidor para Java. A
diferencia de una web tradicional donde cada página tiene una URL con parámetros
(`?page=2&q=texto`), JSF mantiene el **estado de la vista en el servidor** y lo
sincroniza con el cliente mediante un token llamado **`ViewState`**.

Conceptos clave que aparecen una y otra vez:

- **`javax.faces.ViewState`**: un token (a veces cifrado, a veces un par de
  números) que representa el estado de la vista en el servidor. **Casi toda
  interacción requiere reenviarlo.** Si se envía uno inválido o expirado, el
  servidor responde con `ViewExpiredException`.
- **Postback**: en JSF, hacer clic en un botón o paginar no es un `GET` a una URL
  nueva, sino un **`POST` del formulario completo** de vuelta a la misma vista,
  con campos especiales que indican qué componente disparó la acción.
- **`JSESSIONID`**: cookie de sesión. El `ViewState` y los resultados de búsqueda
  suelen estar ligados a esta sesión, así que hay que **persistir cookies** entre
  peticiones.
- **PrimeFaces / RichFaces**: dos librerías de componentes sobre JSF. Cada una
  arma sus peticiones AJAX de forma distinta (nombres de parámetros, formato de
  respuesta). OEFA usa **PrimeFaces**; PJ usa **RichFaces**.

### La consecuencia práctica

Un scraper HTTP puro debe **imitar exactamente los POST que emitiría el
navegador**: mismos nombres de campo, mismo `ViewState` vigente, mismas cookies,
mismos headers. El reto central de este proyecto fue **descubrir la forma exacta
de esas peticiones** para cada portal, sin poder ejecutar su JavaScript.

---

## 2. Arquitectura de la solución

Antes de los desafíos por sitio, la decisión de diseño que los hizo manejables:

### Núcleo agnóstico + adaptadores de sitio

Se separó el código en:

- **`core/`** — piezas reutilizables que no saben nada de ningún sitio: cliente
  HTTP con cookie jar, política de reintentos/backoff, throttling, persistencia
  (JSON/CSV + registro de fallidos), logging.
- **`sites/<sitio>/adapter.ts`** — el **único** lugar que conoce los detalles JSF
  de cada portal (nombres de campos, selectores, mecánica de paginación, cómo
  bajar el PDF). Implementan una interfaz común `SiteAdapter`
  (`init`, `listPage`, `resolvePdf`).
- **`orchestrator.ts`** — conduce el flujo genérico: recorrer páginas → extraer →
  persistir → descargar PDFs → manejar 429 → reanudar.

**¿Por qué esta arquitectura?**

- **Aísla lo incierto.** Al empezar, no sabíamos la forma exacta de las
  peticiones (sobre todo de PJ, que requería VPN). Encapsular eso en un adaptador
  permitió construir y **probar todo el pipeline resiliente contra OEFA (sin
  VPN)** primero, y luego escribir el adaptador de PJ reutilizando el mismo
  núcleo.
- **Un portal nuevo = un archivo nuevo.** No hay que tocar la lógica de 429,
  persistencia ni reanudación.

**Alternativa considerada:** un scraper monolítico por sitio. Se descartó porque
cada incógnita se habría propagado por todo el código y re-testear habría sido
más caro. El costo de la abstracción (una interfaz pequeña) se pagó de sobra.

---

## 3. Portal OEFA (PrimeFaces)

**URL:** `publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml`
**Stack:** JSF 2 + PrimeFaces 6 (Mojarra). **Sin VPN.**

Se atacó primero **precisamente porque no requiere VPN**: sirvió para validar el
núcleo resiliente de punta a punta antes de enfrentar el portal difícil.

### Desafío 3.1 — La tabla arranca vacía

**Descubrimiento:** al hacer `GET` de la página, la tabla de resultados
(`dt_data`) venía vacía (`Página 1 de 1 (0 registros)`). Los datos no están en el
HTML inicial.

**Causa:** hay que ejecutar una **búsqueda** primero. El botón "Buscar"
(`btnBuscar`) dispara un POST AJAX de PrimeFaces que puebla la tabla.

**Cómo se descubrió:** inspeccionando el HTML inicial (con un script que
descargaba la página y buscaba el formulario, el `ViewState` y los ids de tabla),
se vio el `onclick` del botón: `PrimeFaces.ab({s:"...:btnBuscar", u:"...:pgLista ...:txtNroexp"})`. Ese patrón revela un **partial submit** de PrimeFaces.

**Técnica aplicada:** replicar el POST AJAX de PrimeFaces con estos parámetros
clave:
- `javax.faces.partial.ajax=true`
- `javax.faces.source=...:btnBuscar`
- `javax.faces.partial.execute=@all`
- `javax.faces.partial.render=...:pgLista`
- el `ViewState` vigente

**Resultado:** la respuesta es un XML de `partial-response` con **1753 registros**
y un `ViewState` renovado que se extrae para las siguientes peticiones.

### Desafío 3.2 — Paginación stateful

**Descubrimiento:** no hay URL `?page=N`. La paginación es un componente
`DataTable` de PrimeFaces.

**Técnica aplicada:** POST AJAX con los parámetros de paginación de PrimeFaces:
- `javax.faces.source=...:dt`
- `...:dt_pagination=true`
- `...:dt_first=<page * 10>` (offset, no número de página)
- `...:dt_rows=10`

Cada respuesta trae la tabla re-renderizada y un `ViewState` nuevo que hay que
propagar.

### Desafío 3.3 — Descarga del PDF (el "gotcha" de OEFA)

**Descubrimiento:** la columna "Archivo" de cada fila tiene un enlace con
`onclick="mojarra.jsfcljs(form, {'<compId>':'<compId>','param_uuid':'<uuid>'}, '')"`.
El `param_uuid` identifica el PDF.

**Primera hipótesis (fallida):** "basta el `param_uuid`". Se probó un POST solo
con `param_uuid` + `ViewState` → **devolvió el HTML de la página, no el PDF.**

**Cómo se descubrió la solución:** se probaron **tres variantes** de forma
controlada (un script que comparaba respuestas):
1. Solo `param_uuid` → HTML (falla).
2. `param_uuid` + un compId sintético → HTML (falla).
3. `param_uuid` + **el compId real de la fila** (`...:dt:0:j_idt63`) → **`%PDF`,
   9.4 MB** (funciona).

**Conclusión:** el backend exige **ambos**: el `param_uuid` *y* el id de
componente Mojarra específico de esa fila. Por eso el adaptador captura los dos
del `onclick` de cada fila.

**Técnica aplicada:** POST full-form (no AJAX) con `param_uuid` + `compId` +
`ViewState`; la respuesta es `application/octet-stream` con el nombre real en
`Content-Disposition`.

### Resumen OEFA

| Aspecto | Mecanismo |
| --- | --- |
| Sesión | `GET` inicial → `JSESSIONID` + `ViewState` |
| Cargar datos | POST AJAX `btnBuscar` (filtros vacíos) → 1753 registros |
| Paginar | POST AJAX DataTable (`dt_first`, `dt_rows`) |
| Parsear | `cheerio` sobre las filas `dt_data` (7 columnas) |
| PDF | POST full-form con `param_uuid` **+ compId de fila** |

---

## 4. Portal Poder Judicial (RichFaces)

**URL:** `jurisprudencia.pj.gob.pe/jurisprudenciaweb/faces/page/resultado.xhtml`
**Stack:** JSF 2 + **RichFaces 4.2.2** (Mojarra). **Requiere VPN a Perú.**

Este fue el objetivo real del desafío y **el mucho más difícil**. Aquí es donde
se concentró el trabajo de ingeniería inversa.

### Desafío 4.0 — Acceso: requiere VPN a Perú

El portal solo responde desde IP peruana. Se resolvió conectando una VPN
comercial con salida en Perú. Este fue un requisito de infraestructura, no de
código, pero condicionó toda la estrategia: **cada intento contra el sitio
dependía de la VPN**, así que se priorizó capturar bien los datos en cada sesión.

### Desafío 4.1 — Es RichFaces, no PrimeFaces

**Descubrimiento:** el primer sondeo del HTML reveló recursos
`org.richfaces.resources` y llamadas `RichFaces.ajax(...)` — un framework
distinto a OEFA, con otro protocolo AJAX (`org.richfaces.ajax.component`,
`javax.faces.behavior.event`, etc.).

**Implicación:** no se podía reutilizar el conocimiento de PrimeFaces; había que
descubrir el protocolo de RichFaces desde cero.

### Desafío 4.2 — Flujo multi-página (inicio → resultado)

**Descubrimiento:** la búsqueda **no** ocurre en `resultado.xhtml`. Empieza en
`inicio.xhtml`, donde está el formulario `formBuscador` (con pestañas General y
Especializada). Al buscar, el servidor **redirige** a `resultado.xhtml`, que
muestra los resultados.

**Cómo se descubrió:** un `GET` directo a `resultado.xhtml` devolvía la página de
resultados **vacía**. Al capturar la navegación real desde el navegador, se vio
la secuencia `inicio.xhtml` (POST) → `resultado.xhtml` (GET tras redirect).

### Desafío 4.3 — El botón "Buscar" lo genera JavaScript (el bloqueo grande)

Este fue **el desafío central** y el que más iteraciones tomó.

**Síntoma:** al replicar el POST de búsqueda con los campos visibles del
formulario, el servidor respondía `200` pero con la **página vacía** (22 KB), sin
ejecutar la búsqueda. Faltaba algo.

**Intentos fallidos (documentados por honestidad):**
1. POST desde `inicio.xhtml` con botones candidatos (`j_idt31`, `j_idt69`...) →
   vacío.
2. POST desde `resultado.xhtml` con `j_idt136` → vacío.
3. Seguir el redirect manualmente, cookie jar persistente → el texto de búsqueda
   se conservaba, pero **la búsqueda no se ejecutaba**.

**Descubrimiento de la causa raíz:** al descargar el HTML "crudo" de
`inicio.xhtml` (por HTTP, como lo ve el scraper), **el botón Buscar no estaba
ahí**. RichFaces lo **genera con JavaScript en el cliente** según la pestaña
activa. Un scraper HTTP nunca ve ese botón ni los parámetros que inyecta.

**La técnica que lo resolvió — interceptar el DOM en vivo:** como el botón y sus
parámetros solo existen tras ejecutar el JS, se capturó el formulario **desde el
navegador** (con VPN), leyendo el DOM ya renderizado. Concretamente:

- Se usó la consola del navegador para leer todos los `onclick` de los botones
  del formulario y los campos actuales (`FormData`), y copiarlos al portapapeles
  con `copy(...)`.
- Eso reveló el `onclick` real del botón Buscar de la pestaña General:
  ```
  mojarra.jsfcljs(form, {
    'formBuscador:j_idt31':'formBuscador:j_idt31',
    'forward':'buscar',              ← campo faltante clave
    'busqueda':'especializada',      ← campo faltante clave
    'formBuscador:j_idt34':'21',     ← orden (Fecha Resolución)
    'formBuscador:j_idt35':'DESC',   ← dirección
    'formBuscador:j_idt36':'Principal',
    'formBuscador:j_idt37':'1'       ← número de página
  })
  ```

**La clave:** faltaban **`forward=buscar`** y **`busqueda=especializada`** —
parámetros que Mojarra inyecta al hacer submit y que **disparan la lógica de
búsqueda** del lado servidor. Sin ellos, el POST se acepta pero no busca.

**Resultado:** replicando esos campos desde código, el POST a `inicio.xhtml`
devuelve un `302` a `resultado.xhtml` y, al seguirlo, **159,871 resultados en
15,988 páginas**.

#### Alternativas consideradas para este bloqueo

| Alternativa | Por qué se descartó / no se eligió |
| --- | --- |
| **Adivinar los campos por fuerza bruta** | Se intentó y no convergía; cada intento gastaba sesión de VPN y no revelaba los campos ocultos que genera el JS. |
| **Usar Puppeteer/Playwright** para ejecutar el JS | **Prohibido por el desafío.** Habría sido lo natural para un sitio JS-dependiente, pero la regla lo impide. |
| **Interceptar el DOM en vivo (elegida)** | Permite descubrir los parámetros exactos que inyecta el JS **una sola vez**, y luego reproducirlos con HTTP puro. Respeta la regla: el navegador solo se usó para *descubrir*, no forma parte del scraper. |
| **Capturar con HAR** | Se usó como apoyo, pero el POST de búsqueda se "consumía" en el redirect 302 y no siempre quedaba registrado; el HAR sí sirvió para capturar el HTML de resultados y el `ServletDescarga`. |

> **Nota metodológica honesta:** el navegador se utilizó como **herramienta de
> descubrimiento** (equivale a leer documentación de la API que el sitio no
> publica). El **scraper entregado no usa navegador**: reproduce las peticiones
> con `axios`. Esta distinción es defendible y es exactamente cómo se hace
> ingeniería inversa de un endpoint no documentado.

### Desafío 4.4 — Paginación por spinner + botón IR

**Descubrimiento:** en `resultado.xhtml` hay un input numérico `spinner`
(`maxValue=15988`) y un botón "IR" (`j_idt447`). Los números de página son un
`dataScroller` de RichFaces.

**Intento fallido:** re-lanzar la búsqueda desde `inicio.xhtml` con
`j_idt37=<página>` → devolvía **siempre la página 1** (el servidor ignora ese
campo para paginar).

**Cómo se descubrió la solución:** analizando el HTML de resultados, se vio que
el botón IR es un `<input type="submit">` **plano** (sin `jsfcljs`), que envía el
**formulario de resultados completo**. La paginación es un postback de ese
formulario con `spinner=N`.

**Técnica aplicada — replay del formulario:** el adaptador **serializa con
`cheerio` todos los campos** del formulario de resultados de la página actual
(inputs, selects, textareas — omitiendo botones), sobrescribe `spinner` y
`spinner2` con el número de página destino, y añade `j_idt447=IR`.

**Verificación:** se comparó el conjunto de UUIDs de la página 1 vs la página 2 →
**cero solapamiento** (páginas realmente distintas). Esta prueba fue la que
confirmó que la paginación funcionaba de verdad y no repetía la primera página.

**¿Por qué serializar todo el formulario en vez de mandar campos mínimos?**
Porque RichFaces valida el estado del formulario contra el `ViewState`; enviar un
subconjunto incompleto hacía que el postback no paginara. Reproducir el
formulario completo replica fielmente lo que enviaría el navegador.

### Desafío 4.5 — Descarga del PDF (sorprendentemente simple)

**Descubrimiento:** cada resultado tiene un enlace directo
`<a href="/jurisprudenciaweb/ServletDescarga?uuid=<UUID>">`. A diferencia de
OEFA, **basta un `GET` con la cookie de sesión** — sin POST, sin `ViewState`, sin
compId.

**Verificación:** `GET ServletDescarga?uuid=48720d72-...` → `%PDF-1.4`, 335 KB,
nombre en `Content-Disposition`. Además se comprobó que **los UUID son estables**
(no de sesión): un UUID capturado en una sesión anterior seguía descargando el
PDF después.

**De dónde salen los datos de cada ítem:** toda la metadata (tipo de recurso, nro
de expediente, pretensión, fecha, sala, sumilla, UUID) viaja en el **JSON del
`onclick`** del botón "Ver ficha" (`j_idt491`). El adaptador extrae ese JSON en
lugar de rascar el HTML disperso — es más robusto.

### Desafío 4.6 — Doble escaping en el JSON de RichFaces

**Síntoma:** al parsear la metadata, los UUID salían con backslashes
(`48720d72\-233f...`) y las fechas como `26\/06\/2026`.

**Causa:** el JSON del `onclick` está **doblemente escapado**: primero como
atributo HTML (`&quot;`, `&#39;`) y luego con escapes de JavaScript
(`\\u002D` para `-`, `\\\/` para `/`). Además, el número de backslashes es
**impar** en algunos casos, lo que rompía un `replace` ingenuo.

**Técnica aplicada:** una función de "desescape" en dos fases:
1. Decodificar entidades HTML (`&quot;`→`"`, etc.).
2. Colapsar cualquier secuencia de backslashes seguida de `u002D`/`/`/`"` al
   carácter correcto, y eliminar backslashes de escape residuales.

**Cómo se descubrió:** imprimiendo los **bytes crudos** del fragmento
(`repr()` en Python) para ver el escaping exacto, en vez de fiarse de cómo se veía
en pantalla.

### Desafío 4.7 — El redirect 302 apunta a `http://` (ECONNRESET)

**Síntoma:** al integrar la búsqueda en el cliente HTTP real (axios con
auto-follow de redirects), el POST fallaba con `ECONNRESET`.

**Causa:** el `302` del servidor devuelve un `Location` con esquema **`http://`**
(no `https`). Al seguir axios ese salto por HTTP plano, el servidor **resetea la
conexión**.

**Cómo se descubrió:** en el probe manual (con el módulo `https` nativo) sí
funcionaba porque se seguía el redirect **manualmente forzando https**; al pasar a
axios con auto-follow, apareció el reset. Comparar ambos comportamientos reveló la
diferencia.

**Técnica aplicada:** desactivar el auto-follow (`maxRedirects: 0`) para esa
petición, leer el `Location`, **forzarlo a `https://`** y hacer el `GET`
manualmente con la misma sesión.

### Resumen Poder Judicial

| Aspecto | Mecanismo |
| --- | --- |
| Acceso | VPN a Perú (requisito de red) |
| Sesión | `GET inicio.xhtml` → `JSESSIONID` + `ViewState` |
| Búsqueda | POST `inicio.xhtml` con `j_idt31` + **`forward=buscar`** + `busqueda=especializada` → 302 → resultados |
| Redirect | `Location` en `http://` → forzar `https://` y seguir a mano |
| Paginar | Serializar el formulario de resultados + `spinner=N` + `j_idt447=IR` |
| Parsear | JSON del `onclick` `j_idt491` (metadata completa) |
| PDF | `GET ServletDescarga?uuid=<UUID>` (UUID estable, solo cookie) |

---

## 5. Desafíos transversales

Estos aplican a ambos portales y viven en el **núcleo** (`core/`).

### 5.1 — Manejo de HTTP 429 (rate limiting)

**Requisito explícito del desafío.** El scraper debe detectar 429, reintentar con
backoff, saltar tras varios intentos y registrar los fallidos.

**Implementación:**
- **Backoff exponencial con jitter**: la espera crece como `base * 2^intento` más
  un componente aleatorio (full jitter) para evitar reintentos sincronizados.
- **`Retry-After` como piso**: si el servidor indica cuánto esperar, se respeta
  ese valor **como mínimo**, aunque exceda el techo del backoff.
- **Skip-and-record**: tras `maxRetries`, se lanza un `RateLimitExhaustedError`
  tipado; el orquestador lo captura, registra el documento en `failed.json` y
  continúa.
- **Modo `--retry`**: reintenta solo los documentos del registro de fallidos.

**Bug encontrado y corregido (por pruebas reales):** una primera versión aplicaba
el jitter **sobre** el `Retry-After` y lo recortaba al techo, con lo que a veces
esperaba **menos** de lo que el servidor pedía. Se detectó con un test contra un
servidor local que devolvía `Retry-After: 2` y se verificó que la espera fuese
≥ 2 s. Se corrigió tratando `Retry-After` como piso inviolable.

**Alternativa considerada:** try/catch de reintento en cada llamada. Se descartó
por repetitivo y propenso a errores; centralizarlo en un único cliente HTTP
mantiene uniforme el comportamiento.

### 5.2 — Throttling proactivo

Además de reaccionar al 429, se **previene** con un retardo mínimo configurable
entre peticiones (`--min-delay`) y un tope de concurrencia. Mejor no disparar el
límite que tener que recuperarse de él.

### 5.3 — Persistencia y reanudación (resumibilidad)

El desafío permite no descargar todo de una vez, pero exige demostrar que el
scraper **puede** recorrer todo. Para eso:
- Se guarda el **cursor de última página** (`state.json`) tras cada página.
- Los registros se **fusionan por id estable** (sin duplicados).
- Se **omiten PDFs ya presentes** en disco.
- Los fallidos quedan en `failed.json` para un pase de reintento.

Así, un `Ctrl-C` y re-ejecución continúa donde quedó.

### 5.4 — Sesión JSF (cookie jar)

Ambos portales ligan el `ViewState`/resultados a la cookie `JSESSIONID`. El
cliente HTTP usa un **cookie jar** (`tough-cookie` + `axios-cookiejar-support`)
que persiste cookies en toda la cadena de peticiones, imitando al navegador.

### 5.5 — Nombres de archivo descriptivos y seguros

Los PDFs se guardan con un nombre construido de la metadata (fecha + tipo +
expediente) **saneado** para el sistema de archivos (se quitan caracteres
ilegales y de control) y con el id como sufijo para evitar colisiones.

> **Anécdota técnica:** al escribir el saneador, un regex de caracteres de
> control terminó con bytes NUL literales en el archivo fuente (lo volvía
> "binario"). Se detectó, se reescribió el regex con escapes de texto
> (`\x00-\x1f`) y se verificó que el archivo quedara en texto limpio. Es un
> ejemplo de por qué conviene revisar los bytes, no solo lo que se ve en pantalla.

---

## 6. Técnicas de descubrimiento

Resumen del **método** usado para hacer ingeniería inversa de ambos portales
(útil para explicar el "cómo" en la entrevista):

1. **Sondeo por HTTP.** Scripts que descargan el HTML crudo y extraen: `ViewState`,
   ids de formulario, ids de tabla, referencias a PrimeFaces/RichFaces, contadores
   de registros. Revela la estructura *tal como la ve el scraper* (sin JS).

2. **Comparación controlada de variantes.** Cuando algo no funciona (p. ej. la
   descarga de OEFA), se prueban variantes mínimas y se comparan respuestas para
   aislar el campo exacto que importa. Es "bisección" aplicada a peticiones HTTP.

3. **Inspección del DOM en vivo.** Para lo que el JS genera dinámicamente (el
   botón de PJ), se lee el DOM ya renderizado desde la consola del navegador y se
   copian los parámetros reales. El navegador es **herramienta de descubrimiento**,
   no parte del scraper.

4. **Captura HAR.** Exportar el tráfico de red del navegador para inspeccionar
   peticiones/respuestas completas (headers, cuerpos, redirects).

5. **Lectura de bytes crudos.** Ante problemas de encoding/escaping, inspeccionar
   los bytes reales (`repr()`, hexdump) en vez de fiarse de la representación en
   pantalla (que puede mentir por la codificación de la terminal).

6. **Verificación empírica de cada afirmación.** No se dio por bueno nada sin
   probarlo contra el sitio real: que la paginación avanza (UUIDs distintos), que
   el PDF es válido (magic bytes `%PDF-`), que el 429 respeta `Retry-After`, etc.

---

## 7. Glosario

- **JSF (JavaServer Faces):** framework de UI del lado servidor para Java; mantiene
  el estado de la vista en el servidor.
- **ViewState (`javax.faces.ViewState`):** token que representa el estado de la
  vista; debe reenviarse en cada postback.
- **Postback:** POST del formulario completo de vuelta a la misma vista para
  disparar una acción (buscar, paginar), en lugar de un GET a una URL nueva.
- **PrimeFaces / RichFaces:** librerías de componentes sobre JSF, con protocolos
  AJAX distintos. OEFA = PrimeFaces; PJ = RichFaces.
- **Mojarra:** la implementación de referencia de JSF; `mojarra.jsfcljs` es la
  función JS que arma y envía el formulario en un postback.
- **`ViewExpiredException`:** error de JSF cuando el `ViewState` enviado ya no es
  válido (sesión expirada); el adaptador lo detecta y re-inicializa la sesión.
- **Partial submit / partial-response:** el POST AJAX de PrimeFaces y su respuesta
  XML con fragmentos de HTML a actualizar.
- **`dataScroller` / `spinner`:** componentes de paginación de RichFaces (números
  de página y el campo numérico con botón "IR").
- **Cookie jar:** almacén de cookies que persiste `JSESSIONID` entre peticiones,
  imitando al navegador.
- **Backoff exponencial con jitter:** estrategia de reintento donde la espera
  crece exponencialmente y se le suma aleatoriedad para evitar reintentos
  sincronizados.
- **`Retry-After`:** cabecera HTTP con la que el servidor indica cuánto esperar
  antes de reintentar; se respeta como piso.
