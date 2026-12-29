Feature: Deleting mail erases it

  @criterion-1
  Scenario: A message a person deletes is erased after the window and does not come back
    Given a mailbox holding three messages, and a second mail app with them in its view and not yet told of any change
    When the person expunges two of them in their mail app, and the window passes on the mailbox's clock
    Then their bytes and rows are gone, the second app's FETCH of one is answered with a tagged NO and its connection stays open, and delivering either again does not bring it back

  @criterion-2
  Scenario: A real client reads the refusal of an erased message as a NO
    Given Python's imaplib connected to a server hosting the session, with a message in its view whose bytes are erased
    When imaplib fetches only that message
    Then imaplib reports NO and raises no other error, and its next command is answered

  @criterion-3
  Scenario: An erase stopped partway finishes on its own
    Given a mailbox with 2,500 messages past the window, no session registered and no alarm set
    When erasing starts and is stopped by a crash partway
    Then it resumes with no call to the mailbox, and ends with no byte and no row of those messages

  @criterion-4
  Scenario: A real kill on local workerd resumes the erase
    Given 10,000 expunged messages past the window on local workerd
    When the process is killed with SIGKILL three times during the erase, and restarted on the same state each time
    Then the erase ends with no object and no row of those messages

  @criterion-5
  Scenario: A retention rule keeps a deleted message's bytes until it ends
    Given a mailbox with a retention rule that ends after the window
    When the person expunges a message, and the window passes on the mailbox's clock
    Then a fresh SELECT does not show the message, its bytes are still stored, and they are erased when the rule ends

  @criterion-6
  Scenario: Retries from a mail app leave one Sent copy and one notice
    Given a person's message refused for one of its recipients
    When their mail app submits it three times, each try's bytes differing
    Then their Sent holds one copy, and their INBOX one notice

  @criterion-7
  Scenario: A silent session is logged out, and an idling one is not
    Given a mail app's session past LOGIN, and another mail app's session in IDLE
    When 30 minutes pass on the sessions' clock with no command from either
    Then the first is sent BYE and closed, and the idling session stays open
