package io.tracepulse.agent.operator;

import org.springframework.stereotype.Component;

@Component
public class AgentLeadership {
    private volatile boolean leading;

    public boolean isLeading() {
        return leading;
    }

    void started() {
        leading = true;
    }

    void stopped() {
        leading = false;
    }
}
