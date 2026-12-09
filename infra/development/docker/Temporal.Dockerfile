# Persistent development Temporal, reachable only through Railway private networking.
FROM temporalio/temporal:1.10.1@sha256:b228dadf9cdb6c7c02a1394b89dd76f827aac9760e458fce42f0899a10141225
# Railway mounts a new volume as root; the database must be writable on first boot.
USER root
EXPOSE 7233 8080
CMD ["server", "start-dev", "--ip", "::", "--headless", "--http-port", "8080", "--db-filename", "/data/temporal.db"]
