# Cinema Searcher

Busca una película en el **IMAX Theatre de Showcase Norcenter** (el único IMAX de Argentina) o en **Cinemark**, y ordena las funciones con un **puntaje de 1 a 100** que explica por qué está cada una en su lugar. Dentro de cada función muestra el mapa de butacas, con las mejores libres en amarillo.

## Requisitos

- Windows 10 u 11: las credenciales se cifran con DPAPI de Windows.
- [Node.js](https://nodejs.org/) 18 o superior.
- Google Chrome o Microsoft Edge instalado.
- Una cuenta propia en [Showcase](https://www.todoshowcase.com) y/o [Cinemark](https://www.cinemark.com.ar): sin sesión, los cines no muestran el mapa de butacas.

## Instalación y uso

```powershell
git clone <url-de-este-repositorio> cinema-searcher
cd cinema-searcher
npm install
npm start
```

Abrí http://localhost:3210 y elegí dónde buscar:

- **IMAX:** muestra toda la cartelera IMAX, con todas las fechas publicadas (preventas incluidas). Si escribís una película, filtra; el buscador solo sugiere películas con funciones IMAX.
- **Cinemark** o **Ambos:** escribí la película y tocá **Buscar**.

Cada función tiene **Ver asientos**: abre el mapa de la sala con las butacas recomendadas en amarillo. Pasando el mouse por una butaca ves su fila y número. Las 15 funciones IMAX más próximas se leen solas; el número se cambia en Preferencias. Con «Actualizar cada N min», la búsqueda se repite sola.

## Cuentas e ingreso

Ambos sitios piden iniciar sesión para mostrar butacas. En **Cuentas** cargás tu usuario y contraseña de cada sitio y tocás **Guardar y probar**.

- **Dónde se guardan:** en `.secrets/credentials.dat`, cifradas con DPAPI de Windows. Solo tu usuario de Windows en esta PC puede descifrarlas. La interfaz nunca las muestra; solo ve el usuario enmascarado.
- **Sesión vencida:** si se pierde la sesión, la app vuelve a ingresar sola con esas credenciales y reintenta la lectura.
- **Si el ingreso automático falla:** la app no insiste durante 30 minutos, para que el sitio no bloquee tu cuenta, y avisa. **Ingresar a mano** abre Chrome con el formulario; ingresás vos y la ventana se cierra sola.
- **Cinemark y su protección anti-robots:** a veces rechaza el ingreso automático (código 401). En ese caso, usá «Ingresar a mano». La sesión de Cinemark dura bastante, así que casi nunca hace falta.

El servidor solo acepta conexiones desde esta PC (127.0.0.1).

## Cómo se leen las butacas

- **IMAX / Showcase:** se leen solas para todas las funciones IMAX. La app entra al paso «Selección de Asiento» con 1 entrada General y sale sin avanzar. Showcase no asigna butaca en ese paso.
- **Cinemark:** se lee **solo cuando abrís una función**. Para mostrar el mapa, Cinemark crea una orden y asigna una butaca por 5 minutos. La app lee el mapa y cancela la orden enseguida con el botón «No, vuelvo más tarde» de la propia web, así que la butaca queda retenida unos segundos. Si no pudiera cancelarla, Cinemark la libera sola a los 5 minutos.
- **Salas con zonas (p. ej. DBOX):** se muestra la sala entera, pero solo cuentan las butacas de la zona que vende esa función. Las demás aparecen como contorno.
- **Avisos del cine:** si Cinemark muestra un aviso (p. ej. «Complejo sin aire acondicionado»), aparece en el detalle de la función.

## Puntaje (1–100)

| Criterio | Máx. | Cómo se calcula |
|-|-|-|
| Mejores butacas | 45 | Mejor bloque de N butacas juntas libres según la zona ideal: centro horizontal, de 1 a 3 filas detrás de la fila del medio. Estar demasiado adelante penaliza más que atrás. Suma un extra si quedan varias libres en la zona ideal. |
| Cercanía de fecha | 20 | Baja de a poco: hoy ≈ 20, a 10 días ≈ 7, a 3 semanas ≈ 2. |
| Horario | 15 | Puntaje completo dentro de tu franja (18 a 23 por defecto); baja un 25 % por hora fuera de ella. |
| Disponibilidad | 10 | Porcentaje de butacas libres. |
| Cine preferido | 10 | 10 si es un cine preferido; 7 si es IMAX; 4 si es formato premium (XD, Infinity Vision). |

Mientras una función de Cinemark no se abre, el primer criterio se estima por ocupación y vale como máximo la mitad.

## Configuración

Los valores por defecto están en `config.default.json`. Lo que cambies desde «Preferencias» se guarda en `config.json`, que es local y no se sube al repositorio. Se puede ajustar: cines preferidos, cantidad de entradas, franja horaria, días hacia adelante (0 = todas las fechas), cuántas funciones IMAX se leen solas, si sumar las demás salas de Showcase y cine de referencia de Cinemark. Ese cine trae también sus 4 cines más cercanos.

## Privacidad

Nada personal se guarda en el repositorio. Todo queda en tu PC, en carpetas que `.gitignore` excluye:

| Carpeta o archivo | Qué contiene |
|-|-|
| `.secrets/` | Tus credenciales, cifradas con DPAPI |
| `.profile/` | El perfil del navegador automatizado, con las sesiones de los cines |
| `config.json` | Tus preferencias |
| `tmp/` | Registros locales |

## Límites

- Depende de la estructura actual de ambas webs: si cambian, hay que ajustar `src/showcase.js`, `src/cinemark.js` o `src/auth.js`.
- Usa el Google Chrome (o Edge) instalado, porque Windows bloquea la ventana del Chromium que trae Playwright.
- Lee las webs públicas de los cines; no es una aplicación oficial de Showcase ni de Cinemark ni está asociada a ellos. Usala con moderación y bajo los términos de cada sitio.

## Licencia

[MIT](LICENSE)
