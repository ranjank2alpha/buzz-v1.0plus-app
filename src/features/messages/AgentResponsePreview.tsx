import type { MouseEvent, ReactNode } from "react";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { RobotIcon } from "../../shared/design-system/icons";
import { useMessageDensity } from "../../shared/theme/message-density";
import { profileTarget } from "../profiles/target";
import styles from "./Messages.module.css";

/** Incoming message geometry for work that has not published a response yet. */
export function AgentResponsePreview({
  name,
  pubkey,
  picture,
  participants = [],
  layout = "timeline",
  children,
  stackPrevious = false,
  bylineHint,
  canOpenProfile,
  openProfile,
}: {
  bylineHint?: ReactNode;
  stackPrevious?: boolean;
  name: string;
  pubkey: string;
  picture?: string | undefined;
  participants?: readonly {
    id: string;
    name: string;
    picture?: string | undefined;
  }[];
  layout?: "timeline" | "thread" | "continuation" | undefined;
  children: ReactNode;
  canOpenProfile?: ((target: string) => boolean) | undefined;
  openProfile?: ((target: string) => boolean) | undefined;
}) {
  // A flat list's group avatar is on its first row; a continuation keeps only
  // the label, which names the row while its byline is omitted.
  const flat = useMessageDensity() === "compact";
  const hiddenAvatar = stackPrevious && flat;
  const avatars: typeof participants = participants.length
    ? participants.slice(0, 3)
    : [{ id: pubkey, name, picture }];
  const profileClick = (id: string) => {
    const target = profileTarget(id, { agent: true });
    if (!target || !openProfile || !canOpenProfile?.(target)) return undefined;
    return (event: MouseEvent<HTMLElement>) => {
      // WebKit does not focus a button on pointer click. The panel uses that
      // focus to return to the opener when it closes.
      event.currentTarget.focus({ preventScroll: true });
      openProfile(target);
    };
  };
  const nameClick = profileClick(pubkey);
  const Author = nameClick ? "button" : "span";
  const portraits = avatars.map((agent) => ({
    ...agent,
    onClick: hiddenAvatar ? undefined : profileClick(agent.id),
  }));
  return (
    <div
      className={styles.message}
      data-stack-previous={stackPrevious || undefined}
      data-layout={layout}
      data-agent-response-preview=""
    >
      <span className={styles.messageGutter} />
      <div className={styles.messageBody}>
        <div className={styles.messageContent}>
          <div className={hiddenAvatar ? "sr-only" : styles.messageAvatar}>
            <span
              className={styles.agentAvatarGroup}
              data-count={Math.max(1, Math.min(participants.length, 3))}
              {...(portraits.some((agent) => agent.onClick)
                ? {}
                : {
                    role: "img",
                    "aria-label": participants.length
                      ? participants.map((agent) => agent.name).join(", ")
                      : name,
                  })}
            >
              {portraits.map(({ onClick, ...agent }) => {
                const Portrait = onClick ? "button" : "span";
                return (
                  <Portrait
                    key={agent.id}
                    type={onClick ? "button" : undefined}
                    className={`${styles.agentAvatarGroupItem}${onClick ? ` ${styles.agentProfileButton}` : ""}`}
                    data-buzz-ui={onClick ? "" : undefined}
                    title={agent.name}
                    aria-label={
                      onClick ? `View ${agent.name} profile` : undefined
                    }
                    onClick={onClick}
                  >
                    <Avatar
                      src={agent.picture}
                      alt=""
                      fallback={agent.name}
                      shape="squircle"
                      size="fill"
                    />
                  </Portrait>
                );
              })}
            </span>
          </div>
          {!stackPrevious && (
            <div className={styles.messageHeader}>
              <div className={styles.byline}>
                <strong className={styles.author}>
                  <Author
                    type={nameClick ? "button" : undefined}
                    className={
                      nameClick
                        ? `${styles.agentProfileButton} ${styles.authorLink}`
                        : undefined
                    }
                    data-buzz-ui={nameClick ? "" : undefined}
                    onClick={nameClick}
                  >
                    <RobotIcon
                      aria-hidden="true"
                      className={styles.authorAgentIcon}
                    />
                    {name}
                  </Author>
                </strong>
                {bylineHint}
              </div>
            </div>
          )}
          <div className={styles.messageBubble}>{children}</div>
        </div>
      </div>
    </div>
  );
}
