Feature: A person sends mail from a mail app

  @criterion-9
  Scenario: A failure after the reply reaches the person as mail
    Given a person logged in to the submission session
    When they send two messages and one recipient is refused each time
    Then a notice of each, naming that recipient, arrives in their mailbox

  @criterion-10
  Scenario: Mail keeps what a person sent
    Given a person who has sent a message before, and their mail app
    When the app sends a message the provider accepts, the object is stopped before it finishes keeping it, and the app sends the same bytes again
    Then the person's Sent holds one copy of each message

  @criterion-11
  Scenario: A retry is answered from the send log
    Given a message already sent once, its recipients held as accepted, refused for good, refused for now and unknown
    When the mail app sends the same bytes again, and then once more
    Then only the one refused for now is sent to again, the others are answered from what the send log holds, their Sent holds one copy, and each new set of failures is told once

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
