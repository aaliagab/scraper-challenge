# scraper-challenge

[English](README.md) | **Español**

Un scraper HTTP en TypeScript para portales públicos de jurisprudencia del Perú.
Recorre todas las páginas de resultados, extrae los metadatos de cada documento,
descarga los PDFs asociados y maneja el rate limiting del servidor (HTTP 429) con
backoff exponencial — todo sobre HTTP puro, **sin ninguna automatización de
navegador**.

El scraper está construido sobre un núcleo agnóstico del sitio y **adaptadores de
sitio** intercambiables. Se soportan dos objetivos:

- **`jurisprudencia-pj`** (por defecto) — Poder Judicial del Perú
  (`https://jurisprudencia.pj.gob.pe/jurisprudenciaweb/faces/page/resultado.xhtml`).
  Es el objetivo principal del desafío. Es una aplicación JSF 2 / **RichFaces** y
  **requiere una VPN a Perú** para ser accesible. Completamente implementado y
  verificado de punta a punta (búsqueda → paginación por todas las páginas →
  descarga de PDF).
- **`oefa`** — Repositorio Digital de OEFA, Resoluciones del Tribunal de
  Fiscalización Ambiental
  (`https://publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml`). Un portal
  público **sin VPN**, sobre un stack JSF/PrimeFaces. También completamente
  implementado; útil para ejercitar el pipeline sin necesidad de VPN.

> 📄 **[Desafíos técnicos: ingeniería inversa y resolución](DESAFIOS-TECNICOS.md)**
> — memoria detallada de los desafíos enfrentados en ambos portales, cómo se
> descubrieron, las técnicas de scraping aplicadas y las alternativas
> consideradas.

---

## El desafío

> Construir un scraper **en TypeScript desde cero** que navegue por todas las
> páginas de resultados, extraiga los datos de cada documento y descargue los
> PDFs asociados, manejando correctamente los errores de rate limiting (429).

Reglas y requisitos clave:

- **TypeScript es obligatorio.**
- **Sin automatización de navegador / WebDriver** (Puppeteer, Playwright,
  Selenium no están permitidos). Se resuelve con peticiones HTTP (`axios`) y
  parsing de HTML (`cheerio`).
- Navegar por todo el sitio y extraer toda la información disponible de cada
  documento.
- Descargar el PDF de cada documento con un nombre descriptivo en una carpeta
  organizada. No es necesario descargar todo en una sola ejecución para la
  entrega — basta con demostrar que el scraper puede hacerlo.
- **Manejar HTTP 429**: detectarlo, reintentar con backoff exponencial, saltar un
  documento tras varios intentos fallidos, y registrar los documentos fallidos
  para reintentarlos después.
- Entregar un repositorio bien estructurado y documentado con `package.json`,
  este `README.md` y un `.gitignore` apropiado.

> **Nota (del desafío):** el equipo ya posee estos datos; este scraper existe
> únicamente como ejercicio de scraping.

---

## Requisitos

- **Node.js >= 18**
- npm

## Instalación

```bash
# desde la raíz del proyecto
npm install
```

## Uso

Elige el objetivo con `--site`: **`jurisprudencia-pj`** (el objetivo del desafío,
**requiere VPN a Perú**) o **`oefa`** (público, sin VPN). Cada comando de abajo se
muestra para ambos.

> En Windows PowerShell, invoca el CLI directamente (`npx ts-node src/index.ts ...`)
> en lugar de `npm run` — ver la [nota de PowerShell](#windows-powershell) más abajo.

**Corrida pequeña** (primeras 2 páginas, máximo 3 PDFs, 0.7s entre peticiones) —
útil para verlo de punta a punta:

```bash
# Poder Judicial (VPN)
npm run scrape -- --site jurisprudencia-pj --max-pages 2 --limit 3 --min-delay 700
# OEFA (sin VPN)
npm run scrape -- --site oefa --max-pages 2 --limit 3 --min-delay 700
```

**Corrida completa** — recorre **todas** las páginas de resultados y descarga
todos los PDFs (resumible: puedes detenerla con Ctrl-C y volver a ejecutarla;
continúa desde la última página completada):

```bash
# Poder Judicial (VPN)
npm run scrape -- --site jurisprudencia-pj
# OEFA (sin VPN)
npm run scrape -- --site oefa
```

**Reintentar** solo los documentos que fallaron previamente (lee el registro de
fallidos):

```bash
# Poder Judicial (VPN)
npm run retry -- --site jurisprudencia-pj
# OEFA (sin VPN)
npm run retry -- --site oefa
```

**Solo metadatos** (sin descargar PDFs):

```bash
npm run scrape -- --site jurisprudencia-pj --skip-pdfs
npm run scrape -- --site oefa --skip-pdfs
```

**Compilar y ejecutar** el JavaScript resultante en lugar de `ts-node`:

```bash
npm run build
npm start -- --site jurisprudencia-pj --max-pages 2
npm start -- --site oefa --max-pages 2
```

> El `--` separa los argumentos de npm de los flags del scraper.

### Windows PowerShell

`npm run` en PowerShell puede quitar el `--` inicial de tus flags, con lo que
llegan como argumentos posicionales sueltos. El scraper lo detecta y **aborta con
un mensaje claro** en vez de lanzar un crawl sin límites. En PowerShell, ejecuta
el CLI directamente:

```powershell
# Poder Judicial (VPN)
npx ts-node src/index.ts --site jurisprudencia-pj --max-pages 2 --limit 3 --min-delay 700
# OEFA (sin VPN)
npx ts-node src/index.ts --site oefa --max-pages 2 --limit 3 --min-delay 700
```

(Git Bash y cmd manejan bien la forma `npm run scrape -- ...`.)

### Flags de línea de comandos

| Flag | Descripción | Por defecto |
| --- | --- | --- |
| `--site <key>` | Adaptador objetivo: `oefa` o `jurisprudencia-pj` | `jurisprudencia-pj` |
| `--max-pages <n>` | Detenerse tras procesar `n` páginas | todas las páginas |
| `--limit <n>` | Detenerse tras recolectar `n` documentos | sin límite |
| `--min-delay <ms>` | Retardo mínimo entre peticiones (throttle) | `1000` |
| `--max-retries <n>` | Máximo de intentos para una petición con rate limit | `5` |
| `--retry` | Reintentar solo el registro de documentos fallidos | apagado |
| `--skip-pdfs` | Solo extraer metadatos; no descargar PDFs | apagado |

### Variables de entorno

Todos los flags tienen equivalentes como variable de entorno, más algunos ajustes
adicionales:

| Variable | Descripción | Por defecto |
| --- | --- | --- |
| `SCRAPER_SITE` | Adaptador objetivo | `jurisprudencia-pj` |
| `SCRAPER_BASE_URL` | Sobrescribe la URL objetivo | según el sitio |
| `SCRAPER_MIN_DELAY_MS` | Retardo mínimo entre peticiones | `1000` |
| `SCRAPER_MAX_CONCURRENCY` | Máximo de peticiones concurrentes | `1` |
| `SCRAPER_MAX_RETRIES` | Máximo de intentos para una petición con rate limit | `5` |
| `SCRAPER_BASE_BACKOFF_MS` | Retardo base para el backoff exponencial | `1000` |
| `SCRAPER_MAX_BACKOFF_MS` | Tope para una espera individual de backoff | `60000` |
| `SCRAPER_REQUEST_TIMEOUT_MS` | Timeout por petición | `30000` |
| `SCRAPER_OUTPUT_DIR` | Carpeta raíz de salida | `./output` |
| `SCRAPER_USER_AGENT` | Cabecera User-Agent | cadena UA de Chrome |
| `SCRAPER_PJ_QUERY` | (solo PJ) texto de búsqueda libre | `recurso` |
| `SCRAPER_PJ_CORTE` | (solo PJ) filtro de corte `buCorte` (1 = Corte Suprema) | `1` |
| `LOG_LEVEL` | `DEBUG` \| `INFO` \| `WARN` \| `ERROR` | `INFO` |

## Estructura de la salida

Todo se escribe bajo la carpeta de salida (`./output` por defecto, que está en
`.gitignore`):

```
output/
├── data/
│   ├── documents.json   # registros normalizados, fusionados por id estable
│   └── documents.csv    # vista plana en CSV de los mismos registros
├── pdfs/                # PDFs descargados, con nombres descriptivos
│   └── <resolucion>_<id>.pdf
├── failed.json          # registro de documentos a reintentar (id, url, motivo, intentos)
└── state.json           # última página completada (usada para reanudar)
```

- **Resumible:** el progreso se guarda tras cada página. Al reejecutar, continúa
  desde la última página completada y omite los PDFs que ya están en disco.
- **Sin duplicados:** los registros se fusionan por un id estable, así que las
  reejecuciones nunca crean duplicados.

## Arquitectura

```
src/
├── index.ts            # punto de entrada CLI: carga config, elige adaptador, ejecuta
├── config.ts           # valores por defecto + env + parsing de flags CLI
├── types.ts            # contratos compartidos (DocumentRecord, SiteAdapter, ...)
├── orchestrator.ts     # bucle de crawl; 429 skip-and-record; reanudación; modo retry
├── core/               # bloques reutilizables, agnósticos del sitio
│   ├── http-client.ts  # axios + cookie jar (sesión JSF) + retry-on-429
│   ├── retry.ts        # backoff exponencial + jitter; respeta Retry-After
│   ├── rate-limiter.ts # throttle de retardo mínimo + tope de concurrencia
│   ├── persistence.ts  # JSON/CSV, registro de fallidos, cursor, nombres de archivo
│   └── logger.ts       # logging con niveles y marca de tiempo
└── sites/
    ├── jsf-utils.ts                # helpers JSF compartidos (ViewState, view-expiry)
    ├── jurisprudencia-pj/adapter.ts # adaptador del Poder Judicial (RichFaces)
    └── oefa/adapter.ts             # adaptador de OEFA (PrimeFaces)

test/                   # tests unitarios (node:test) de la lógica pura
```

El **núcleo** no sabe nada de ningún sitio concreto. Cada **adaptador de sitio**
es el único lugar que conoce los nombres de campos JSF, los selectores HTML, la
mecánica de paginación y cómo resolver un PDF de su portal. Esto mantiene
uniformes la resiliencia ante rate limiting y el manejo de sesión, y hace que
agregar un nuevo portal sea cuestión de escribir un adaptador.

### Cómo funciona el crawl JSF

Ambos portales son aplicaciones JSF (Mojarra) que mantienen el estado del lado
del servidor y no exponen una API GET paginada simple. Cada adaptador reproduce
los postbacks exactos que su portal espera.

**Poder Judicial (`jurisprudencia-pj`, RichFaces):**

1. **`init`** — GET a `inicio.xhtml` para la cookie de sesión + `ViewState`.
2. **Búsqueda** — POST del botón Buscar de la pestaña General (`j_idt31` +
   `forward=buscar`, `busqueda=especializada`, campos de ordenamiento). El
   servidor redirige (302) a `resultado.xhtml`, que renderiza los resultados
   (10 por página). *(El `Location` del 302 usa `http://`; el adaptador lo sigue
   forzando HTTPS, porque el servidor cierra la conexión en el salto por HTTP
   plano.)*
3. **Paginación** — se reenvía (POST) `resultado.xhtml` con el formulario de
   resultados completo, el número de página escrito en los inputs `spinner` y el
   botón IR (`j_idt447`).
4. **Descarga** — cada resultado incluye un enlace `ServletDescarga?uuid=<UUID>`;
   un GET simple con la cookie de sesión transmite el PDF.

**OEFA (`oefa`, PrimeFaces):**

1. **`init`** — GET a la página para la sesión + `ViewState` (la tabla arranca
   vacía).
2. **Búsqueda** — un POST parcial (AJAX) de PrimeFaces carga todo el conjunto de
   resultados.
3. **Paginación** — un POST de paginación del DataTable de PrimeFaces avanza
   página por página.
4. **Descarga** — la celda "Archivo" de cada fila tiene un enlace de comando
   Mojarra; al enviar (POST) su id de componente junto con `param_uuid` se
   transmite el PDF (el servidor requiere **ambos**, no solo el uuid).

### Manejo de rate limiting (HTTP 429)

Todas las peticiones pasan por un único cliente que:

- limita (throttle) las peticiones salientes (`--min-delay`) para evitar disparar
  el límite,
- ante **429/503** reintenta con **backoff exponencial + jitter**, respetando
  siempre la cabecera `Retry-After` como piso,
- tras `--max-retries` se rinde, lanzando un `RateLimitExhaustedError` tipado.

El orquestador captura ese error, **registra el documento en `failed.json`** y
continúa. Ejecutar con `--retry` luego reintenta solo esos documentos.

## Tests

Los tests unitarios cubren la lógica pura y determinista (sin red): parsing de
flags CLI, comportamiento de retry/backoff, saneado de nombres de archivo,
serialización a CSV y el desescape de valores de RichFaces. Usan el runner de
tests integrado de Node — **sin dependencias adicionales**.

```bash
npm test               # ejecuta los tests unitarios
npm run typecheck      # chequeo de tipos de src
npm run typecheck:test # chequeo de tipos de src + tests
```

## Adaptadores de sitio

| Adaptador | Stack | Estado | Notas |
| --- | --- | --- | --- |
| `jurisprudencia-pj` | JSF / RichFaces | ✅ Implementado y verificado de punta a punta | El objetivo del desafío. **Requiere VPN a Perú.** Búsqueda, paginación por todas las páginas y descarga de PDF verificadas contra el sitio en vivo. |
| `oefa` | JSF / PrimeFaces | ✅ Implementado y verificado de punta a punta | Público, **sin VPN**. Útil para ejercitar el pipeline sin VPN. |

## Tecnología

- **Lenguaje:** TypeScript
- **Dependencias de runtime:** `axios`, `cheerio`, `tough-cookie`, `axios-cookiejar-support`
- **Dependencias de desarrollo:** `typescript`, `ts-node`, `@types/node`
- **Sin** librerías de automatización de navegador ni WebDriver, por diseño y por
  las reglas del desafío.
