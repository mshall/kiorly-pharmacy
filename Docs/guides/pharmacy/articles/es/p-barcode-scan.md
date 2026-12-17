---
guideId: p-barcode-scan
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT
riskTier: OPERATIONAL
personas: [cashier, assistant, pharmacist]
lastVerified: origin/main@879d419
---

# Escanear un código de barras en caja, en recepción y en el catálogo

## 1. Objetivo

- Quién: Cualquiera que venda o reciba stock.
- Resultado: Se encuentra el producto; en recepción, un código GS1 también completa lote y caducidad para que los revise.

## 2. Dónde empezar

- Ruta: Punto de venta
- Acceso directo: `/pos  ·  /receiving  ·  /catalogue`
- En teléfono o tableta: Un lector que escribe como teclado funciona en el campo de escaneo en cualquier dispositivo. En el teléfono puede teclear el número.

## 3. Antes de empezar

- Haga clic primero en el campo de escaneo para que el lector escriba allí. En caja está activo automáticamente.

## 4. Pasos

1. Complete **Escanee un código de barras o escriba un nombre**. En caja: escanee o teclee el código; el artículo se añade al carrito. _(se aplica si: `perm:pos.sell`)_
2. Complete **Escanear código de barras (GS1)**. En recepción: escanee el código GS1 del envase. **Completa el producto, el lote y el vencimiento**. Compare siempre lote y caducidad con el envase. _(se aplica si: `perm:inventory.receive`)_
3. Complete **Buscar**. En el catálogo: el cuadro de búsqueda acepta marca, principio activo o código de barras (**Nombre comercial, principio activo o código de barras**). _(se aplica si: `perm:catalogue.read`)_

## 5. Qué puede variar en su caso

- **Sin conexión** (`state:online=false`): La caja busca el código en el catálogo sin conexión; si no está muestra **No hay ningún artículo con este código de barras en el catálogo sin conexión.**
- **Escaneo de números de serie** (`flag:pharmacy.serial_scan`): El escaneo de números de serie es una pantalla aparte, visible solo si está activado para la farmacia.

## 6. Qué debe ver si salió bien

En caja el artículo aparece en el carrito con su precio. En recepción aparece una línea con producto, lote y caducidad rellenos.

## 7. Corregir, cancelar o revertir

- Quite un artículo escaneado por error del carrito con los botones de cantidad, o de la lista de recepción con su botón de eliminar, antes de confirmar.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **No se encontró el código de barras** | El código no está en el catálogo. | Busque por nombre; si el producto es nuevo, consulte a quien gestiona el catálogo. |
| **El código de barras no está en el catálogo** | El código del envase no coincide con ningún producto. | Use la búsqueda de producto bajo el campo de escaneo y escriba lote y caducidad a mano. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-pos-sale`, `p-receive-stock`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.
