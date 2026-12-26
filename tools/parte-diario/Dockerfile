FROM debian:bookworm-slim

# LibreOffice sin ventanas con su enlace Python (python3-uno), el cliente de PostgreSQL para los respaldos,
# psycopg y olefile (lee los .msg de Outlook de la correspondencia). Todo desde los paquetes de Debian para que la
# imagen sea reproducible.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      libreoffice-calc python3-uno python3-psycopg python3-olefile postgresql-client-15 fonts-dejavu-core ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*

ENV LANG=C.UTF-8 PYTHONUNBUFFERED=1 PARTE_SOFFICE=/usr/bin/soffice
WORKDIR /app
COPY parte/ /app/parte/
COPY schema.sql /app/schema.sql

RUN useradd -r -m -d /home/parte parte && mkdir -p /var/lib/parte-diario && chown parte /var/lib/parte-diario
USER parte

# «migrar» corre con el dueño del esquema (PARTE_DB). Si hay PARTE_DB_SERVICIO_PASSWORD, el ciclo se conecta con el rol
# parte_servicio, que no puede tocar el esquema ni los candados de solo agregar.
CMD ["sh", "-c", "python3 -m parte migrar && exec python3 -m parte ciclo --rol-servicio"]
