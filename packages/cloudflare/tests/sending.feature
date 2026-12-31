Feature: Mail is received and sent

  @criterion-9
  Scenario: A provider reports what happened to a sent message
    Given the sending Worker with the send log on D1, and two messages it sent to the same people
    When Resend posts an authentic webhook for the first, and Cloudflare's sending events for both arrive on the queue
    Then the send log holds what happened to each recipient of the first, once, and a webhook that is not authentic, or comes to a path nobody registered, is refused

  @criterion-10
  Scenario: Whoever runs mail releases a held recipient
    Given the send log holding a recipient as unknown
    When whoever runs mail runs the release statement for that recipient, and the message is sent again
    Then that recipient is reached
