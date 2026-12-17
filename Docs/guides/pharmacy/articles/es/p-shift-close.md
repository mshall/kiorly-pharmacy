---
guideId: p-shift-close
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, manager]
lastVerified: origin/main@879d419
---

# Contar el cajón y cerrar el turno

## 1. Objetivo

- Quién: Cajero o responsable con permiso de turno; entradas y salidas de efectivo requieren permiso de cajón.
- Resultado: El turno se cierra y un informe Z muestra ventas, efectivo esperado, efectivo contado y diferencia.

## 2. Dónde empezar

- Ruta: Punto de venta
- Acceso directo: `/pos`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Termine o retenga los carritos abiertos y compruebe que las ventas sin conexión se sincronizaron.
- Cuente primero el efectivo físico.

## 4. Pasos

1. Seleccione **Punto de venta**.
2. Seleccione **Entradas / salidas de efectivo**. Solo si se añadió o retiró efectivo del cajón: registre **Entrada de efectivo** o **Salida de efectivo** con un motivo. _(se aplica si: `perm:pos.cash_drawer AND state:shift=OPEN`)_
3. Seleccione **Informe X**. Opcional: instantánea en vivo del turno abierto. No lo cierra. _(se aplica si: `perm:pos.shift AND state:shift=OPEN`)_
4. Seleccione **Cerrar turno**. Indique **Efectivo contado** y confirme. _(se aplica si: `any(perm:pos.shift | perm:pos.cash_drawer)`)_
5. Revise **Informe Z**. Lea ventas, efectivo esperado y contado y diferencia, y cierre la ventana.

## 5. Qué puede variar en su caso

- **Diferencia** (`state:variance!=0`): Una diferencia entre efectivo esperado y contado genera una alerta para el responsable. No cambie el conteo para ocultarla: recuente y comunique.
- **Sin permiso de cajón** (`!perm:pos.cash_drawer`): No se muestra el botón de entradas/salidas; pida a un responsable registrar los movimientos.

## 6. Qué debe ver si salió bien

La ventana del informe Z lista los totales del turno. En caja, la insignia indica que no hay turno abierto y la venta queda en pausa hasta abrir otro.

## 7. Corregir, cancelar o revertir

- Un turno cerrado no puede reabrirse desde esta pantalla. Si el conteo fue erróneo, avise al responsable antes de abrir el siguiente turno para explicar la diferencia.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **Abra un turno de caja para empezar a vender.** | No hay turno abierto. | Abra un turno con el botón de abrir turno. |
| **Ingrese un importe mayor que 0, con hasta dos decimales (por ejemplo, 25,50).** | El efectivo contado no es un importe válido. | Use dígitos y hasta dos decimales y confirme. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-pos-sale`, `p-pos-offline-uncertain`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.
