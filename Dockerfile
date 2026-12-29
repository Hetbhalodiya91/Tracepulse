FROM eclipse-temurin:21-jre AS java-runtime
WORKDIR /opt/tracepulse
USER 10001:10001
ENTRYPOINT ["java", "-jar", "/opt/tracepulse/app.jar"]

FROM java-runtime AS server
COPY tracepulse-server/target/tracepulse-server-0.1.0-SNAPSHOT.jar app.jar
EXPOSE 8080

FROM java-runtime AS agent
COPY tracepulse-agent/target/tracepulse-agent-0.1.0-SNAPSHOT-exec.jar app.jar
EXPOSE 8081

FROM nginxinc/nginx-unprivileged:1.28-alpine AS web
ENV TRACEPULSE_API_UPSTREAM=tracepulse-server:8080
COPY deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY tracepulse-web/dist/ /usr/share/nginx/html/
EXPOSE 8080
