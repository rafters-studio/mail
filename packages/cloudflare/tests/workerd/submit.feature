Feature: A person sends mail from a mail app

  @criterion-7
  Scenario: A mail app's retry sends nothing twice
    Given a person whose message was sent and whose reply was dropped
    When their mail app sends the same bytes again
    Then nothing is sent a second time, and the app gets the answer the first try earned

  @criterion-8
  Scenario: The reply says what happened to the recipients
    Given a person logged in to the submission session
    When they send to recipients of whom one is accepted and one is refused for good
    Then the reply accepts the message, and it is not said to have reached the refused recipient

  @criterion-9
  Scenario: A failure after the reply reaches the person as mail
    Given a person logged in to the submission session
    When they send a message and one recipient is refused
    Then a notice naming that recipient arrives in their mailbox

  @criterion-10
  Scenario: Mail keeps what a person sent
    Given a person's mailbox and their mail app
    When the app sends a message the provider accepts, the object is stopped before it finishes keeping it, and the app sends the same bytes again
    Then the person's Sent holds one copy of what was sent

  @criterion-11
  Scenario: A retry is answered from the send log
    Given a message already sent once, its recipients held as accepted, refused for good and unknown
    When the mail app sends the same bytes again
    Then each recipient is answered from what the send log holds, and none already reached is sent to

  @criterion-12
  Scenario: A later bounce reaches the mailbox that sent the message
    Given a message a person sent, whose sending address has since moved to another mailbox
    When the provider reports it bounced
    Then the notice arrives in the mailbox that sent it, never the address's new one

  @criterion-13
  Scenario: A mail app sends a message, pausing partway through
    Given the Worker in front with the submission path, and a mail app logged in
    When the app sends a message and pauses 12 seconds partway through its data
    Then the message is accepted whole

  @criterion-14
  Scenario: A silent submission session is closed, and a busy one is not
    Given a logged-in session that is sending data, and another that is silent
    When 300 seconds pass on the sessions' clock
    Then the silent session is closed with 421, and the busy one stays open
