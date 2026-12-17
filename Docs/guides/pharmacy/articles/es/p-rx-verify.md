---
guideId: p-rx-verify
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_PHARMACIST_ONLY
personas: [pharmacist]
lastVerified: origin/main@879d419
---

# Verificar una receta: confirmar medicamento y cantidad, y luego validar o rechazar (solo farmacéutico)

## 1. Objetivo

- Quién: Farmacéutico con permiso de validación. Cajeros y asistentes no pueden hacer este paso.
- Resultado: La receta queda validada y lista para dispensar, o rechazada con un motivo registrado.

## 2. Dónde empezar

- Ruta: Prescriptions › Verification
- Acceso directo: `/rx`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- La receta se ingresó y aparece en la lista de verificación.
- Esta guía describe las pantallas. El criterio profesional y los procedimientos de su farmacia deciden el resultado.

## 4. Pasos

1. Seleccione **Prescriptions**.
2. Seleccione **Verification**.
3. Seleccione **Abrir**. En la fila de la receta. _(se aplica si: `perm:rx.validate`)_
4. Revise **Known allergies**. Lea las alergias y la lista de incidencias que muestra la página.
5. Seleccione **Identify the medicine**. Solo en líneas que muestran **Needs a pharmacist to identify the medicine**: elija el medicamento real. _(se aplica si: `perm:rx.validate AND state:line=NEEDS_ID`)_
6. Seleccione **Confirm quantity**. _(se aplica si: `perm:rx.validate`)_
7. Seleccione **Validate prescription**. _(se aplica si: `perm:rx.validate AND state:rx=RECEIVED_OR_VALIDATING`)_
8. Seleccione **Reject prescription**. Alternativa a validar: indique **Motivo** y confirme. _(se aplica si: `perm:rx.validate AND state:rx=RECEIVED_OR_VALIDATING`)_

## 5. Qué puede variar en su caso

- **No es farmacéutico** (`!perm:rx.validate`): No se muestran validar ni rechazar. Pida al farmacéutico de turno.
- **Requiere correcciones** (`state:rx=VALIDATING`): El estado **Needs fixes** indica problemas que corregir antes de validar.

## 6. Qué debe ver si salió bien

La insignia cambia a «Validada» (o «Rechazada»). Una receta validada muestra la sección de dispensación.

## 7. Corregir, cancelar o revertir

- La validación no tiene botón de deshacer en esta pantalla. Una receta rechazada queda registrada con su motivo. Si una receta validada no debe dispensarse, no inicie la dispensación; use la cancelación de la guía de dispensación si ya empezó.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| Rechazar exige un motivo | El motivo es obligatorio (mínimo 3 caracteres). | Escriba un motivo breve y claro y confirme. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-rx-intake`, `p-rx-dispense`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> Estas etiquetas se muestran en inglés en pantalla (texto pendiente de revisión nativa): "Prescriptions", "Verification", "Known allergies", "Identify the medicine", "Confirm quantity", "Validate prescription", "Reject prescription"

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.
