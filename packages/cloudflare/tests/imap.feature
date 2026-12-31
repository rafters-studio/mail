Feature: A mail app reads mail over IMAP

  @criterion-12
  Scenario: New mail reaches every mail app, however it arrives
    Given a person's INBOX open in one mail app in IDLE, a second mail app logged in to the same mailbox, and a third that has logged out of it
    When deliveries arrive out of order, close together, one whose bytes are gone, and more at once than a page holds
    Then both apps are told of every delivery that can be read, each once, none is lost, and a revoke would still reach both

  @criterion-13
  Scenario: One mail app's changes reach the others
    Given a person's INBOX open in two mail apps, one in IDLE
    When the other changes a flag and expunges a message
    Then the idling app is told of both, and the app that made them is not kept waiting

  @criterion-15
  Scenario: A mail app's conversation continues after its connection's object is evicted
    Given a mail app connected through the IMAP Worker, with INBOX selected
    When the session object is evicted partway through a command, after another app expunged a message, and while idling
    Then the app sees the same UIDs it knew, is told of the expunge, hears mail that arrived while it was evicted, and a 25 MiB reply arrives in order

  @criterion-16
  Scenario: A connection that never logs in writes nothing and is closed
    Given a client connected through the IMAP Worker that has not logged in
    When it sends 1,000 NOOPs, one to a frame, its object evicted after every 100
    Then nothing is saved for it, and it is closed

  @criterion-18
  Scenario: Only the bridge reaches an IMAP session
    Given the Worker in front of the session objects, with its bridge secret set
    When a request arrives with a wrong secret, with no secret, and from the bridge with the secret
    Then only the bridge's request reaches a session

  @criterion-20
  Scenario: Hostile mail at the limit stops neither a person's mailbox nor the app that reads it
    Given a mailbox under a 128 MB heap holding a 25 MiB delivery of each hostile shape, and a good delivery after them
    When a mail app logs in, selects INBOX and fetches each hostile message whole
    Then the mailbox opens with the good delivery in it, and every fetch is answered with the stored octets

  @criterion-21
  Scenario: A mail app opens a message at the provider's 25 MiB limit
    Given a mailbox holding a 25 MiB message of plain text and one with a large attachment
    When a mail app fetches the first whole, and of the second the structure, the header, a part, a partial range and the whole
    Then every fetch is answered with the stored octets, under a 128 MB heap, and for the whole, the part and the range of the second the heap and its ArrayBuffers together stay under 100 MB

  @criterion-1
  Scenario: A message storage fails to give reaches the person once storage gives it
    Given a person's INBOX open in a mail app in IDLE
    When a message arrives whose bytes storage first refuses and then breaks off giving, mail from an hour later arrives twice meanwhile, and storage then works
    Then the app is told of the later mail while storage is failing, is told of the message once storage gives it, and is told of nothing more by another pull

  @criterion-2
  Scenario: Messages a person un-deletes survive the app that marked them, which has not heard
    Given a person's INBOX open in two mail apps, with two messages marked deleted in the first, one of them flagged too, and both un-deleted in the second
    When the first, which has not heard, opens one of them and then closes the mailbox
    Then a fresh SELECT shows both, neither marked deleted and the flagged one still flagged, and both can still be read once the erase window has passed

  @criterion-3
  Scenario: A flag set in one mail app survives a change in another that has not heard of it
    Given a person's INBOX open in two mail apps, with one message
    When they flag it in the first, and in the second, which has not heard, open it and mark it answered
    Then both apps, once told, show it flagged, read and answered

  @criterion-5
  Scenario: Different mail under one Message-ID reaches the person, and a copy of the same mail does not
    Given a person's INBOX holding a message
    When a second message arrives with the same Message-ID and another Date, and then a mailing-list copy of the first
    Then the person sees both messages once each, and nothing is kept of the copy

  @criterion-24
  Scenario: A message a person deletes is erased after the window and does not come back
    Given a mailbox holding three messages, and a second mail app with them in its view and not yet told of any change
    When the person expunges two of them in their mail app, the second app reads one of the two, and the window passes on the mailbox's clock
    Then the second app was given that message whole, their bytes and rows are then gone, its FETCH of one is answered with a tagged NO and its connection stays open, and delivering either again does not bring it back

  @criterion-25
  Scenario: A retention rule keeps a deleted message's bytes until it ends
    Given a mailbox with a retention rule that ends after the window
    When the person expunges a message, and the window passes on the mailbox's clock
    Then a fresh SELECT does not show the message, its bytes are still stored, and they are erased when the rule ends

  @criterion-26
  Scenario: A silent session is logged out, and an idling one is not
    Given a mail app's session past LOGIN, and another mail app's session in IDLE
    When 30 minutes pass on the sessions' clock with no command from either
    Then the first is sent BYE and closed, and the idling session stays open
