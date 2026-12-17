---
guideId: p-rx-intake
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_RECORD_WRITE
personas: [pharmacist, assistant]
lastVerified: origin/main@879d419
---

# Registrar una receta en el mostrador (papel, escaneo o traspaso entrante)

## 1. Objetivo

- Quién: Farmacéutico o asistente con permiso de ingreso de recetas.
- Resultado: La receta queda registrada y espera en la lista de verificación a que un farmacéutico la revise.

## 2. Dónde empezar

- Ruta: Prescriptions
- Acceso directo: `/rx`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Tiene la receta en mano o escaneada. Registrarla no dispensa nada.
- Use solo los registros de su farmacia. No introduzca datos reales de pacientes en una cuenta de formación.

## 4. Pasos

1. Seleccione **Prescriptions**.
2. Seleccione **New prescription**. _(se aplica si: `perm:rx.intake`)_
3. Complete **Patient name**. O elija un cliente existente en la lista superior. Añada **Patient phone** y **Known allergies** si los conoce. _(se aplica si: `perm:rx.intake`)_
4. Complete **New prescriber**. O elija un prescriptor conocido. Añada **Prescriber licence no.** si figura en la receta. _(se aplica si: `perm:rx.intake`)_
5. Complete **Issue date**. Luego **Valid for (days)**, **Refills allowed** y **Priority** como figura en la receta. _(se aplica si: `perm:rx.intake`)_
6. Elija **Scan or photo of the prescription**. Opcional: adjunte foto o PDF de la receta en papel. Las fotos grandes se reducen automáticamente. _(se aplica si: `perm:rx.intake`)_
7. Elija **Add a drug**. Busque por nombre o código de barras y fije **Cant.** y **Directions** en cada línea. _(se aplica si: `perm:rx.intake`)_
8. Seleccione **Save prescription**. _(se aplica si: `perm:rx.intake`)_

## 5. Qué puede variar en su caso

- **Traspaso entrante de otra farmacia** (`perm:rx.intake`): Abra **Transfers**, seleccione **Transfer in** y complete la farmacia de origen y los artículos.
- **Sin permiso de ingreso** (`!perm:rx.intake`): No se muestra el botón de nueva receta. Aún puede leer la lista si su rol lo permite.

## 6. Qué debe ver si salió bien

Se abre la página de la receta nueva con estado «Recibida».

## 7. Corregir, cancelar o revertir

- Antes de guardar, quite una línea errónea con su botón de eliminar. Después, un farmacéutico puede rechazar la receta con un motivo (vea la guía de verificación).

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **Add at least one medicine before creating the prescription.** | No se añadió ningún medicamento. | Añada al menos un artículo. |
| **Quantity must be a whole number of 1 or more.** | La cantidad no es un entero de 1 o más. | Corrija la cantidad en la línea y guarde de nuevo. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-rx-verify`, `p-rx-dispense`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> Estas etiquetas se muestran en inglés en pantalla (texto pendiente de revisión nativa): "Prescriptions", "New prescription", "Patient name", "New prescriber", "Issue date", "Scan or photo of the prescription", "Add a drug", "Save prescription"

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.
