---
guideId: p-stock-count
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: OPERATIONAL_FINANCIAL
personas: [assistant, pharmacist, manager]
lastVerified: origin/main@879d419
---

# Contar el stock y aprobar las diferencias

## 1. Objetivo

- Quién: Quien tiene permiso de conteo cuenta; quien tiene permiso de aprobación aprueba o rechaza.
- Resultado: Las cantidades contadas se comparan con las esperadas; tras aprobar, el stock se ajusta y cada diferencia queda como movimiento registrado.

## 2. Dónde empezar

- Ruta: Inventario › Conteos de inventario
- Acceso directo: `/inventory`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Cuente cada lote antes de enviar: la pantalla indica cuántos faltan.
- Si es posible, pause la venta de los artículos en conteo para que las cantidades no cambien.

## 4. Pasos

1. Seleccione **Inventario**.
2. Seleccione **Conteos de inventario**. _(se aplica si: `perm:inventory.count`)_
3. Seleccione **Iniciar un conteo completo**. _(se aplica si: `perm:inventory.count`)_
4. Complete **Contado**. Indique la cantidad contada de cada lote (entero ≥ 0). El progreso aparece como **{{done}} de {{total}} lotes contados**. _(se aplica si: `perm:inventory.count`)_
5. Seleccione **Enviar para aprobación**. _(se aplica si: `perm:inventory.count`)_
6. Seleccione **Aprobar las diferencias**. Revise **Diferencia** por lote y confirme **Aprobar y registrar**. Una diferencia de controlado requiere testigo. _(se aplica si: `perm:inventory.count.approve`)_
7. Seleccione **Rechazar el conteo**. Alternativa: cerrar el conteo sin modificar el stock. _(se aplica si: `perm:inventory.count.approve`)_

## 5. Qué puede variar en su caso

- **Solo conteo** (`!perm:inventory.count.approve`): Usted cuenta y envía. La aprobación la hace otra persona con permiso.

## 6. Qué debe ver si salió bien

Tras aprobar, el conteo se cierra, el stock coincide con lo contado y el diario muestra los ajustes con quien contó y quien aprobó.

## 7. Corregir, cancelar o revertir

- Antes de aprobar: rechace con **Rechazar el conteo** y empiece de nuevo. Después los ajustes son registros permanentes; un error se corrige con otro ajuste con motivo.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **Cuente cada lote antes de enviar: aún hay {{n}} vacío(s).** | Algunos lotes no tienen cantidad contada. | Cuente los lotes restantes y envíe. |
| **Ingrese un número entero igual o mayor que 0.** | Una cantidad no es un entero de 0 o más. | Corrija la cantidad señalada. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-stock-alerts`, `p-bank-reconciliation`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.
