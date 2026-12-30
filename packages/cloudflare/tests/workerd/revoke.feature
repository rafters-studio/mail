Feature: Whoever runs mail revokes a mailbox

  @criterion-1
  Scenario: Whoever runs mail revokes a mailbox
    Given a mailbox with a selected session, an idling session, a logged-in unselected session and another password's session
    When whoever runs mail revokes the mailbox
    Then every session is told BYE and closed, and the revoke reports how many it told and closed

  @criterion-2
  Scenario: A mailbox is revoked while its mail app is sending
    Given a submission session logged in to the mailbox, partway through receiving a message
    When the mailbox is revoked
    Then the session is closed, and the message is not sent

  @criterion-4
  Scenario: New mail reaches the sessions registered with a mailbox
    Given a mailbox with an idling IMAP session and a logged-in unselected one
    When new mail arrives
    Then the idling session is told, and neither session is closed
