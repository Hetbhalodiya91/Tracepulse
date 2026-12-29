FROM postgres:16-alpine
RUN apk add --no-cache age
COPY backup.sh /backup.sh
USER 70:70
ENTRYPOINT ["/bin/sh", "/backup.sh"]
