---
guideId: p-bank-reconciliation
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [manager, owner]
lastVerified: origin/main@879d419
---

# Conciliar un extracto bancario con pagos de tarjeta, InstaPay, Fawry y monedero

## 1. Objetivo

- Quién: Responsable o propietario con permiso de conciliación; una segunda persona con permiso de aprobación lo cierra.
- Resultado: Cada línea bancaria se concilia con un pago registrado o se ignora con motivo, y luego dos personas cierran el extracto.

## 2. Dónde empezar

- Ruta: Conciliación bancaria
- Acceso directo: `/reconciliation`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Exporte el extracto de su banco en CSV con fecha, importe, referencia y descripción. Los ingresos son positivos. Importar el mismo archivo dos veces se detecta.

## 4. Pasos

1. Seleccione **Conciliación bancaria**.
2. Elija **Archivo del extracto (CSV)**. _(se aplica si: `perm:finance.reconcile`)_
3. Seleccione **Importar**. _(se aplica si: `perm:finance.reconcile`)_
4. Seleccione **Abierto**. Abra el extracto importado de la lista. _(se aplica si: `perm:finance.reconcile`)_
5. Seleccione **Conciliar automáticamente**. _(se aplica si: `perm:finance.reconcile`)_
6. Seleccione **Conciliar**. Para una línea abierta: elija el pago con el mismo importe. O use **Ignorar** con un motivo como comisión bancaria. _(se aplica si: `perm:finance.reconcile`)_
7. Seleccione **Preparar el cierre**. _(se aplica si: `perm:finance.reconcile`)_
8. Seleccione **Aprobar el cierre**. La hace una persona distinta de quien lo preparó. _(se aplica si: `perm:finance.reconcile.approve`)_

## 5. Qué puede variar en su caso

- **Misma persona** (`perm:finance.reconcile.approve`): **Usted preparó este cierre, así que lo aprueba otra persona.**

## 6. Qué debe ver si salió bien

El estado pasa de abierto a pendiente de aprobación y cerrado, y la página muestra cuándo se cerró y cuánto se concilió.

## 7. Corregir, cancelar o revertir

- Una conciliación o ignorado erróneo puede revertirse en la línea mientras el extracto esté abierto o preparado; **Reabrir** reabre un extracto para corregir.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **Ningún pago sin conciliar de esta sucursal tiene este importe.** | No hay pago sin conciliar con este importe en esta sucursal. | Revise importe y sucursal, o ignore la línea con motivo. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-shift-close`, `p-stock-count`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.
