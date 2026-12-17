---
guideId: p-pos-sale
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, assistant, pharmacist]
lastVerified: origin/main@879d419
---

# Realizar una venta en caja: turno, escaneo, pago y finalización

## 1. Objetivo

- Quién: Cajero, asistente o farmacéutico con permiso de punto de venta.
- Resultado: Una venta completada con número de recibo, stock descontado y los pagos introducidos registrados en el turno abierto.

## 2. Dónde empezar

- Ruta: Punto de venta
- Acceso directo: `/pos`
- En teléfono o tableta: La caja es una aplicación web táctil que funciona en tableta. Use ordenador o tableta; el teléfono es posible pero pequeño.

## 3. Antes de empezar

- Abra un turno antes de vender (**Abra un turno de caja para empezar a vender.**). Abrirlo requiere el permiso de turno.
- Los medicamentos con receta y controlados no se venden aquí: dispénselos desde la pantalla de recetas.

## 4. Pasos

1. Seleccione **Punto de venta**.
2. Seleccione **Abrir turno**. Indique **Fondo de caja inicial** y confirme. _(se aplica si: `perm:pos.shift AND state:shift=NONE`)_
3. Complete **Escanee un código de barras o escriba un nombre**. Escanee el código o escriba parte del nombre y elija el producto. Repita por cada artículo. _(se aplica si: `perm:pos.sell`)_
4. Complete **Código de cupón**. Opcional: escriba un cupón y seleccione **Aplicar**. _(se aplica si: `perm:pos.sell`)_
5. Seleccione **Pay**. El atajo F9 hace lo mismo. _(se aplica si: `perm:pos.sell`)_
6. Elija **Forma de pago**. _(se aplica si: `perm:pos.sell`)_
7. Complete **Importe**. Seleccione **Importe exacto** para el importe debido y luego **Add payment**. Repita para pago dividido. _(se aplica si: `perm:pos.sell`)_
8. Seleccione **Completar la venta**. Solo cuando **Importe pendiente** llegue a cero. _(se aplica si: `perm:pos.sell`)_
9. Seleccione **Nueva venta**. _(se aplica si: `perm:pos.sell`)_

## 5. Qué puede variar en su caso

- **Tarjeta, monedero y otros** (`perm:pos.sell`): La caja registra el método y el importe que introduce. No cobra en un terminal de tarjeta desde esta pantalla: cobre antes en su terminal y luego regístrelo aquí. Métodos: efectivo, tarjeta, InstaPay, Fawry, monedero, crédito del cliente y puntos de fidelidad (si el cliente tiene).
- **Venta con seguro** (`flag:pharmacy.insurer_claims`): Aparece la opción **Seguro** cuando las reclamaciones de seguro están activas. Elija primero al cliente.
- **Retener un carrito** (`perm:pos.sell`): **Poner el carrito en espera** guarda el carrito; vuelva a encontrarlo en **Carritos en espera** y seleccione **Reanudar**.

## 6. Qué debe ver si salió bien

Una ventana «Venta completada» muestra la vista previa del recibo con su número y el cambio a devolver.

## 7. Corregir, cancelar o revertir

- Antes de completar, quite un artículo con los botones de cantidad, vacíe el carrito o quite un pago de la lista. Después, use la lista de ventas para devolver, cambiar o anular (vea la guía del recibo); devoluciones y anulaciones requieren aprobación de un responsable.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **No se encontró el código de barras** | El código de barras no está en el catálogo. | Busque por nombre. Si el producto es nuevo, consulte a quien gestiona el catálogo. |
| **This item needs a prescription. Use the Rx queue.** | El artículo requiere receta. | Dispénselo desde la pantalla de recetas. |
| **Abra primero un turno de caja.** | No hay turno abierto. | Abra un turno (requiere permiso) e inténtelo de nuevo. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-pos-offline-uncertain`, `p-pos-receipt-return`, `p-shift-close`, `p-barcode-scan`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> Estas etiquetas se muestran en inglés en pantalla (texto pendiente de revisión nativa): "Pay"

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.
